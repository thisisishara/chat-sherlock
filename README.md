# Convolytics

Conversation analysis and insight extraction. Upload a chat export, run an LLM pipeline over it, then ask questions against the extracted events, entities, and retrieved message windows.

The FastAPI backend serves both the `/api` routes and the built Next.js UI.

## Requirements

- Python 3.12+
- Node.js 20+ and npm
- API keys for the providers you plan to use (OpenAI, Anthropic, Gemini, and/or OpenRouter)

## Setup

```bash
git clone <your-repo-url>
cd convolytics

cp .env.example .env
# edit .env and add provider keys

# backend
uv sync
# or: python -m venv .venv && .venv/Scripts/activate && pip install -e .

# frontend (needed for the first UI build)
cd convolytics-ui
npm install
cd ..
```

## Run

Build the UI and start the API + static frontend on http://127.0.0.1:8000:

```bash
uv run convolytics
```

Useful flags:

```bash
uv run convolytics --host 127.0.0.1 --port 8000
uv run convolytics --skip-ui-build   # reuse an existing convolytics-ui/out
uv run convolytics --no-reload       # disable Python auto-reload
```

Open the app, add providers in Settings, upload a conversation, create a project, then chat once processing completes.

## Development

```bash
uv run pytest
uv run format-backend
uv run format-frontend
uv run format-all
```

Frontend-only iteration (static export still lives in `convolytics-ui/`):

```bash
cd convolytics-ui
npm run dev          # Next.js on :3000; API remains on :8000
npm run build
npm run typecheck
```

The production-style path is still `uv run convolytics`, which builds the export and serves it from FastAPI.

## Docs

- [Architecture](docs/architecture.md)

## What not to commit

Keep `.env`, SQLite (`analyzer.db`), Chroma directories (`chroma_db*`), `.venv/`, `node_modules/`, and build output (`.next/`, `out/`) local. They are gitignored.
