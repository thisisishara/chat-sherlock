# Architecture

Convolytics is a local analysis service: a FastAPI app plus a static Next.js UI. Users upload conversation JSON, choose LLM and embedding models, run a resumable extraction pipeline, then ask questions against the stored results.

## Layout

```
convolytics/
  src/convolytics/     Python package (API, providers, pipeline)
  convolytics-ui/      Next.js App Router UI (static export)
  tests/               Backend tests
  scripts/             One-off maintenance scripts
  docs/                Project docs
```

Python package modules:

| Module | Role |
| --- | --- |
| `app.py` | FastAPI app, SQLite schema, providers, pipeline, `/api` routes |
| `conversation.py` | Parse/normalize conversation JSON, stats, merge helpers |
| `runtime.py` | Token counting, retries, JSON extraction from model output |
| `config.py` | Env-backed tunables (`load_dotenv()`) |
| `frontend.py` | `npm run build` then serve `convolytics-ui/out` |
| `dev.py` | Format/lint entry points |

The Next.js app is a static export (`output: "export"`). In the combined process, relative `fetch("/api/...")` calls hit the same origin as the UI.

## Runtime

`uv run convolytics` (or `python -m convolytics.app`) builds the UI unless `--skip-ui-build` is set, then runs Uvicorn on `convolytics.app:app`.

```
Browser  →  FastAPI
              ├── /api/*     JSON API
              └── /*         static files from convolytics-ui/out
```

Default bind: `127.0.0.1:8000`. Reload is on by default for Python changes.

## Data stores

All project data stays on disk next to the process:

- **SQLite** `analyzer.db` — conversations, projects, pipeline checkpoints, extracted JSON, chats, usage, provider health, pricing.
- **ChromaDB** `chroma_db_project_<id>/` — per-project vector collections for events, entities, and message windows.

Conversation payloads are stored as uploaded JSON. Do not commit these files.

### Main tables

- `conversations` — raw upload
- `projects` — name, linked conversation, LLM/embed models, status/progress
- `project_state` — resumable checkpoints (batches, dedup, synthesis, indexing)
- `extracted_data` — events, entities, global model, participant dossiers
- `chat_sessions` / `qa_history` — Q&A threads
- `usage_log` / `model_pricing` — token and cost accounting
- `providers` / `models` / `provider_health` — configured models and last health check

## Providers

LLM: OpenAI, Anthropic, Gemini, OpenRouter.  
Embeddings: OpenAI, Gemini, OpenRouter.

Keys are read only from the environment (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`). They are never stored in SQLite.

OpenAI and OpenRouter use the OpenAI-compatible client. Anthropic and Gemini have dedicated wrappers. Completions request JSON; `runtime.extract_json` tolerates markdown fences. Calls go through `with_retries` (transient errors and rate limits).

Creating a project requires a successful dummy health check for both the LLM and embedding model.

## Analysis pipeline

Triggered in the background when a project is initialized, resumed, or restarted.

1. **Normalize** the conversation into ordered messages and compute stats.
2. **Batch extract** events and personal entities with overlapping, time-gapped batches. Each finished batch is checkpointed.
3. **Deduplicate** entities with embedding similarity (`DEDUP_SIMILARITY_THRESHOLD`).
4. **Synthesize** a global model and participant dossiers from stats + extracted items.
5. **Index** events, entities, and sliding message windows into Chroma.

Statuses include `extracting`, `deduplicating`, `synthesizing`, `indexing`, `completed`, plus pause/cancel/fail. Restart wipes `project_state`, `extracted_data`, and that project's Chroma directory.

## Question answering

Available only when `status == completed`.

1. Rebuild or open the project's Chroma collections.
2. Plan search queries with the LLM.
3. Retrieve related events, entities, and message windows.
4. Answer with retrieved context, global model, dossiers, and recent chat turns (`CONVERSATION_MEMORY_TURNS`).

Answers are stored on `qa_history` under a `chat_sessions` row.

## UI

Next.js 16 App Router, static export, shadcn/Base UI.

| Route | Screen |
| --- | --- |
| `/` | Project list |
| `/project` | Workspace: status, chat, settings |
| `/settings` | Providers, models, health |
| `/usage` | Token/cost dashboard |

`lib/api.ts` is a thin `fetch` wrapper. There is no Next.js API layer; the browser talks to FastAPI `/api`.

## Trust boundary

This is a single-user local app. API keys live in `.env`. Conversation text, embeddings, and usage logs live in `analyzer.db` and Chroma. None of those paths should be published in git.
