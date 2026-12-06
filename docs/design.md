# chat-sherlock — design

Status: **approved; steps 1 (foundation) and 2 (auth) built.** Wireframes: https://www.figma.com/design/LWNr8100WrQbLtJWBmLxVx

chat-sherlock is a local, multi-user, invite-only web app for importing Snapchat data backups, browsing 1:1 chat history (with media), and asking questions about it with an LLM.

## 1. Scope

In scope

- Import Snapchat "My Data" backups (zip, or an extracted folder) repeatedly; later backups extend earlier ones.
- Detect conversations, let the user pick which to import, show what is new vs already imported.
- 1:1 conversations only.
- Chat viewer with media, voice notes and clear "missing media" placeholders.
- Ask (LLM Q&A) with four scopes: **all chats**, **one chat**, **a selection of messages**, **a period**. Selection and period support "Explain".
- GitHub sign-in; admin-approved invite-only access; per-user "use shared API keys" switch controlled by the admin.
- Everything runs locally via `docker compose`; all data lives in an untracked `.local/` directory inside the repo.

Out of scope (for now)

- **Group chats.** The importer detects them, lists them as "skipped", and never stores them.
- Ollama / local models.
- Hosting on Vercel/Supabase. (Code stays portable Postgres + Next.js.)
- Postgres RLS (see §5), editing or sending messages, dedicated importers for other platforms (other chats come in through the generic JSON format; the importer is an adapter so WhatsApp etc. can get their own later).

## 2. Stack

| Concern | Choice |
| --- | --- |
| Framework | Next.js (App Router), TypeScript, Server Actions + Route Handlers |
| UI | Tailwind v4, shadcn/ui |
| Auth | Auth.js v5, GitHub provider, JWT sessions (same pattern as skilltrack-vibe) |
| DB | PostgreSQL 17 + pgvector, Drizzle ORM, plain SQL migrations checked in |
| Jobs | Small custom Postgres queue (`jobs` table, `FOR UPDATE SKIP LOCKED`) polled by a separate `worker` container |
| LLM | Vercel AI SDK; providers: OpenAI, Anthropic, Gemini, OpenRouter |
| Zip/stream | `yauzl`-style streaming reader; never load a whole export in memory |
| Tests | Vitest (unit + DB integration), Playwright (e2e) |

## 3. Runtime and repo layout

```
chat-sherlock/
  docker-compose.yml
  Dockerfile                 # one image, two entrypoints: web, worker
  .env / .env.example
  .local/                    # untracked (gitignored)
    storage/
      postgres/17/           # PGDATA (bind mount)
      media/<user_id>/<sha256[0:2]>/<sha256>.<ext>
      staging/<import_id>/   # uploaded zips + extracted chat json, deleted after import
      MANIFEST.json          # versions, see §4
    backups/                 # pg_dump output
  src/
    app/                     # routes (UI + /api)
    server/                  # db, importer, analysis, ask, jobs (server-only)
    components/ lib/
  drizzle/                   # SQL migrations
  docs/
```

Compose services

| Service | Role |
| --- | --- |
| `db` | `pgvector/pgvector` image pinned to Postgres 17; port published on `127.0.0.1` only |
| `migrate` | one-shot: applies SQL migrations, then exits; `app` and `worker` depend on it |
| `app` | Next.js standalone build on `:3000` |
| `worker` | same image, runs the job queue: import scan/commit, media copy, embedding, analysis |

Dev loop: `docker compose up db` + `npm run dev` on the host, or the full stack with `docker compose up`.

## 4. Data durability and migrations

Why this matters: the data directory is your archive. It must stay readable years from now.

- `db` image is pinned to an exact tag and digest (resolved with `docker pull` at build time and written to `docs/data-and-migrations.md`). The Postgres **major** version is part of the data path: `.local/storage/postgres/17/`.
- `.local/storage/MANIFEST.json` is written by the app at startup: `{ app_version, schema_version, postgres_major, postgres_image, pgvector_version, embed_model, embed_dims, created_at, last_started_at }`. The app refuses to start if `postgres_major` or `embed_dims` disagree with the manifest.
- **Major Postgres upgrade** = dump and restore into a new `postgres/<N>/` directory. Never upgrade PGDATA in place and never point a newer image at an old directory.
- `npm run db:backup` → `pg_dump -Fc` into `.local/backups/<timestamp>.dump` (plus a copy of MANIFEST.json). `npm run db:restore <file>` restores into a fresh volume.
- Media is content-addressed files, independent of Postgres, and can be copied as-is. Backing up `.local/` (while the db is stopped, or with a dump) captures everything.
- Embedding model or dimension change = new vector column + re-embed job. Raw messages are never touched.
- Migrations are forward-only SQL files; each file has a header comment explaining intent.

## 5. Auth and multi-tenancy

Same model as skilltrack-vibe ADR-012.

- GitHub OAuth only. On sign-in, upsert `users` by GitHub id.
- `users.role` ∈ `admin|user`, `users.approval_status` ∈ `pending|approved|denied`.
- DB trigger + check constraints: GitHub login `thisisishara` is always `admin` + `approved`; no other row can be `admin`; the UI cannot change admins.
- New users start `pending` and see "Approval needed". Admin manages them at `/admin/users` (approve, deny, revoke, re-approve).
- `users.use_shared_keys boolean default false`. Only the admin can change it (always true for the admin). It controls whether a user's LLM/embedding calls may use the server keys from `.env`. Otherwise the user must save their own key.
- Per-user keys: stored in `user_api_keys` encrypted with AES-256-GCM using `APP_ENCRYPTION_KEY`.
- Implementation notes (step 2): `users` + trigger in `drizzle/0002_users.sql`; Auth.js JWT holds only the DB user id, and approval/role are re-read from the DB on every request (`src/server/auth/session.ts`), so revoking access is immediate. `src/proxy.ts` only checks that a session exists. Tests: `tests/db/access-trigger.test.ts`, `tests/data/users.test.ts`, and `tests/db/tenancy-contract.test.ts`, which fails any future table that has no `user_id → users(id)` unless it is on its allowlist.
- Tenancy: every user-owned table has `user_id`. All queries go through one data-access layer that requires a `userId`. A test suite creates two users and asserts that no read, write, job, media URL or Ask retrieval ever crosses users. Postgres RLS is deferred; the schema already supports adding it.
- Media is served only through an authenticated route that checks ownership; media files are never exposed as static assets.

## 6. Data model (v1)

```
users(id, github_id unique, github_login unique, name, avatar_url, role, approval_status,
      use_shared_keys, created_at, last_seen_at)
user_api_keys(user_id, provider, ciphertext, iv, tag, created_at)

imports(id, user_id, filename, file_sha256, exported_at, status, stats jsonb, created_at)
conversations(id, user_id, key, display_name, counterpart_username,
              first_message_at, last_message_at, message_count, created_at,
              unique(user_id, key))
messages(id bigint pk, user_id, conversation_id, sent_at timestamptz,   -- microsecond precision
         sender_is_me bool, sender_username, kind,   -- text|image|video|audio|sticker|snap|other
         body, media_ref, media_id → media, media_status, -- present|missing|none
         content_hash bytea, first_import_id,
         body_norm text generated (lower + unaccent),
         unique(conversation_id, content_hash))
media(id, user_id, sha256, mime, ext, bytes, path, original_name, snap_media_id,
      first_import_id, unique(user_id, sha256))
conversation_imports(import_id, conversation_id, new_messages, new_media)  -- history per backup

windows(id, user_id, conversation_id, start_message_id, end_message_id,
        start_at, end_at, text, embedding vector(EMBED_DIMS), embed_model)
events(id, user_id, conversation_id, occurred_at, title, summary, source_message_ids[], embedding)
entities(id, user_id, conversation_id, kind, name, attributes jsonb, source_message_ids[], embedding)
dossiers(conversation_id, user_id, global_model jsonb, updated_at)
analysis_state(conversation_id, watermark_message_id, status, progress, error, updated_at)

ask_threads(id, user_id, title, scope jsonb, created_at)
ask_messages(id, thread_id, role, content, sources jsonb, provider, model, key_source, usage jsonb, created_at)
usage_log(id, user_id, provider, model, kind, input_tokens, output_tokens, cost_usd, created_at)
```

Indexes: `messages(conversation_id, sent_at, id)`, trigram GIN on `body_norm`, HNSW on `windows.embedding`, `events.embedding`, `entities.embedding`.

`content_hash = sha256(conversation_key | sender | sent_at_µs | kind | body | media_ref)`. This is the dedupe key; Snapchat exports have no stable message id.

## 7. Import flow

1. **Upload.** Browser streams the zip (or the user points to a mounted folder) to `.local/storage/staging/<import_id>/`. Resumable chunks; limit `MAX_UPLOAD_GB`.
2. **Scan** (worker job). Stream the zip, read only the chat-history JSON (and a file listing for media). Output a scan result: conversations with message count, date range, media counts, and for each one the number of messages **not yet in the DB** (by content hash).
3. **Select.** UI table (wireframe 1). Group chats appear greyed out as "Skipped — group chats aren't supported" and cannot be selected. Quick filters: New, New messages, Up to date. "Select new & updated".
4. **Review.** Totals: new messages, media files and size to copy.
5. **Commit** (worker job, per conversation, resumable):
   - Upsert the conversation by `key`.
   - Insert messages in batches with `ON CONFLICT (conversation_id, content_hash) DO NOTHING`.
   - Copy referenced media from the zip into content-addressed storage. Link `messages.media_id`; if a referenced file is not in the backup, set `media_status = 'missing'`.
   - **Back-fill:** for existing messages whose media is `missing`, check whether this backup now contains the file and link it.
   - Update conversation stats, write `conversation_imports`, queue analysis for conversations with new messages.
6. **Cleanup** staging files; keep `imports` row and stats.

Conversation identity: matched by normalized `key` (counterpart username). Rename/merge tooling is a later feature; v1 shows a warning if a username looks like a previously known conversation.

### As built (step 3)

The export format is documented in [snapchat-export-format.md](snapchat-export-format.md). Differences from the sketch above:

- **Upload** is a raw-body `POST /api/imports?filename=…` streamed to `staging/<id>/backup.zip` (XHR progress in the browser; no resumable chunks). The route is excluded from the proxy matcher and checks auth itself. Big backups can instead be dropped in the **inbox folder** (`LOCAL_INBOX_DIR`, mounted read-only) and scanned in place.
- **Dedupe key** is `sha256(conversation | sender | ms | media type | content | occurrence ordinal)`. Media IDs and the saved flag are not part of it, so a later backup updates existing rows instead of duplicating them.
- **Media** is modelled in `message_media` (a message can have several ids). Rows start unlinked (`media_id` NULL = "Missing"); every import links any waiting id whose file is in the backup, for selected or not-selected conversations alike. Most media is genuinely absent from exports, so "Missing" is the normal state.
- Group chats are detected (conversation title, or more than one non-me sender), shown greyed out and never importable, even if a client sends their key.
- Dry run on a real backup (17 conversations, ~249k messages): scan 1.5 s, import 6 s, re-import adds 0 rows.

### As built: import platforms

- The upload box has a source picker (**Snapchat** `.zip` / **Generic JSON** `.json`); the choice is sent as `?platform=` and stored in `imports.platform` (migration `0010`). The route rejects a file whose extension doesn't match the platform. Inbox files get their platform from the extension.
- `src/server/importer/adapters.ts` maps each platform to `{ scan, commit }`; the worker jobs dispatch on `imports.platform`. Everything after normalization (dedupe, batch insert, stats, `conversation_imports`) is shared via `importConversation` / `refreshConversationStats` / `writeConversationImports` in `commit.ts`.
- Generic format and how to add a platform: [generic-import-format.md](generic-import-format.md). Generic conversation keys are `generic:<key>`; Snapchat keys stay unprefixed.

### As built: merging chats

- **Merge** on a chat page (`src/components/chat/merge-chat.tsx` → `mergeConversation` in `src/server/data/merge.ts`) moves every message of the open chat into a chosen chat in one transaction, then deletes the source. Use case: the start of a conversation on another app (imported as generic JSON) folded into its Snapchat chat.
- Message ids are kept (Ask citations still resolve); `sender_username` is rewritten to the target's names by `sender_is_me` (target "me" name, `counterpart_username`). Rows whose `content_hash` already exists in the target are dropped instead of duplicated. `message_media` follows its messages; `conversation_imports` rows are re-keyed and summed.
- **Aliases** (`conversation_aliases`, migration `0011`): the source key and any keys already aliased to it now resolve to the target. `resolveConversationKey` is used by scan (`countExisting`) and commit (`importConversation`), so re-importing the source's export dedupes against the moved rows and adds new ones to the target under its names, without renaming it. Deleting the target cascades its aliases.
- **Analysis:** the source's windows/events/entities/dossier are discarded (cascade). Moved ids above the target's watermark are picked up by the incremental run as usual; ids at or below it go to `analysis_state.backlog_message_ids`, which the window phase includes and then clears, and which counts as pending in the Analysis panel.
- Ask thread scopes and saved source cards pointing at the source are re-pointed at the target. Refused while either chat has an analysis queued or running. Not undoable.

## User documentation

`/docs` (signed-in, own layout, opened in a new tab from the sidebar **Docs** link) is the end-user guide: getting started, importing, the generic format, library, search, indexing/full analysis, Ask, settings, privacy, access. Content lives in `src/app/docs/content.tsx`; update it when user-visible behaviour changes.

## 8. Chat viewer and media

- Virtualized, windowed loading by `(sent_at, id)` keyset pagination; jump to date; in-chat search.
- Media present: image/video/audio rendered from `/api/media/:id` (authenticated, supports HTTP Range).
- Media missing or unsupported: dashed placeholder with a type icon (image, video, voice note, sticker) and a **Missing** badge; a full-size block for images, a compact pill for audio/video. `media_status` drives this; no broken `<img>` ever renders.
- Right panel: counts (present / missing), analysis state, import history, "Re-scan for missing media" (re-links files already in storage).
- **Selection:** click a message to start, shift-click to extend, or use "Select period" (date-range picker). A floating bar shows `N messages selected · range` with **Explain**, **Ask about this**, **Clear**.

### As built (step 4)

- `/chat/[id]` is server-rendered in pages of 100 (keyset cursor on `(sent_at_ms, id)`): "Load older / newer", plus `?around=<message id>` for jumping from a search hit.
- Media is served by `GET /api/media/[id]`: signed-in and approved, row must belong to the caller, path must stay inside the storage root, `Range` supported, `nosniff` and `Content-Security-Policy: sandbox` set. Never serve files from `staging/` or by path.
- A media-type message with no linked file (or an id whose file wasn't in any backup) shows a placeholder icon with a **Missing** badge; text-only messages never do.
- Search lives at `/search` (see "Search (as built)"); the chat header box posts there scoped to the chat.
- **Media gallery:** `/chat/[id]/media` lists every linked file of a chat, newest first (All / Photos / Videos / Audio, with a "missing from your backups" count), loads more on scroll, and opens a lightbox with arrow-key navigation and **Open in chat** (`?around=<message id>`).
- Selecting messages (checkbox on hover) shows a bar with **Explain / Ask**, which links to `/ask?scope=selection&chat=…&messages=<ids>` (capped at 500). The Ask page itself is step 6.

## 9. Analysis pipeline (per conversation, incremental)

Carries over the idea from the Python app, rewritten in TypeScript.

1. Build **windows** (split on time gaps, `SEMANTIC_GAP_SECONDS`; sliding size/stride) for messages after the watermark.
2. Embed windows (batched, rate-limited, retry/backoff).
3. LLM extraction over batches: events and entities, deduplicated by embedding similarity.
4. Update the conversation dossier / global model.
5. Advance `analysis_state.watermark_message_id`. A later import only processes messages after the watermark.

Everything is a queued job with progress written to `analysis_state`, so it survives restarts.

### As built (step 5)

- **Opt-in per conversation, with consent.** Nothing is sent to a provider on import. In a chat, **Analysis** offers *Index for search* (embeddings only) or *Full analysis* (plus extraction and dossier). It shows a rough token estimate and says the chat's text will be sent to the provider; only **Send and start** queues the job. Meaning search sends just the query text.
- **Pipeline** (`src/server/analysis/pipeline.ts`, job `analysis.run`): build windows from messages after `analysis_state.watermark_message_id` (split on `SEMANTIC_GAP_SECONDS`, size `WINDOW_MAX_CHARS`, last two messages overlap) → embed → (full) extract events/entities in ~9k-char batches → update dossier only if something new was found. Each phase resumes from what is still pending (`windows.embedding IS NULL`, `extracted_at IS NULL`), so restarts and failures just continue. A batch whose reply is unusable twice is marked read and skipped rather than looping.
- **De-duplication:** entities by `(conversation, kind, lower(name))` (attributes merged); events by embedding distance < 0.08.
- **Citations:** windows, events and entities store `message_ids` / `source_message_ids`, ready for Ask's source cards.
- **Keys:** `user_api_keys` holds AES-256-GCM ciphertext (key derived from `APP_ENCRYPTION_KEY`; losing it makes stored keys unreadable). Resolution: own key, else shared env key if admin or `use_shared_keys`, else an error shown in the UI before any job is queued. Embeddings are OpenAI-only; the language model is `DEFAULT_LLM_PROVIDER` (openai or anthropic) with `DEFAULT_LLM_MODEL` (**must be set**, no default is guessed).
- **Usage:** every call is logged in `usage_log` (tokens always; cost only if `*_PRICE_*` env vars are set). Settings shows the last 30 days.
- Tests use fake providers; the test config overrides every provider key so tests can never reach a real API.

## 10. Ask

One engine, four scopes (saved in `ask_threads.scope`):

| Scope | Retrieval | Typical use |
| --- | --- | --- |
| **All chats** | hybrid search (vector + full-text) over windows, events, entities across all of the user's conversations | "when did I first mention X to anyone?" |
| **One chat** | same, filtered to one `conversation_id` | "what did we decide about Berlin?" |
| **Selection** | no retrieval: the selected messages themselves (cap ~500), plus ±N surrounding messages and the dossier for context | "explain this exchange" |
| **Period** | messages in the date range of a chat (or all chats); if over the token budget, map-reduce summarize chunks first | "what was going on in March 2023?" |

Flow: plan queries (LLM) → retrieve → build context with token budgets → answer with citations → store sources as message ids/windows so the UI can show source cards and "Open in chat" jumps to the exact messages. Recent turns of the thread are included (`CONVERSATION_MEMORY_TURNS`).

Entry points: the Ask page (scope switcher), "Ask about this chat" in the viewer, and **Explain / Ask about this** from a selection or period (opens Ask with scope pre-filled).

Key resolution per request: user's own key if present, else server key only if `use_shared_keys` is true, else a clear error. `ask_messages.key_source` records which was used; the Ask header shows it.

### As built (step 6)

- `/ask` has a thread list, a scope picker (All chats / One chat / Selection / Period) and source cards under each answer. Entry points: the sidebar, **Ask about this chat**, and **Explain / Ask** on selected messages (opens with the selection pre-filled).
- **All chats / One chat:** hybrid retrieval: nearest passages (meaning), nearest events, the chat's dossier, and exact-word hits with two messages of context on each side, trimmed to a ~24k-character budget. Without an OpenAI key or an indexed chat it falls back to exact words and tells the model (and you) so. There is no separate query-planning LLM call; the question is embedded as written.
- **Selection:** the selected messages (max 500) marked with ▶, plus four messages of context before and after, plus the dossier.
- **Period:** messages of a chat (or all chats) in a UTC date range. Up to ~60k characters are quoted directly; longer periods are summarised in parts (4 at a time, max 40 parts) and the answer is built from those summaries, which is flagged in the answer. Over ~600k characters it asks you to narrow the range.
- Answers cite excerpts as `[n]`; the cited excerpts are stored in `ask_messages.sources` (with a message id for **Open in chat**). If the model cites nothing, the first five excerpts are shown anyway. The question and answer run inline (no queue) and the last `CONVERSATION_MEMORY_TURNS` turns of the thread are included. Each reply records provider, model and whether your key or the shared key was used; all calls land in `usage_log`.
- Privacy: nothing is sent until you press Ask; the composer says which model receives the excerpts.

### As built: Ask agent (replaces the step 6 retrieval)

Ask is a tool-using research agent, not a fixed retrieve-then-answer pipeline (`src/server/ask/answer.ts`, `tools.ts`).

- **Loop:** the model gets the scope, today's date and a roster of the chats in scope (name, Snapchat username, counts, date range, index/analysis status), then calls tools until it can answer, up to `ASK_MAX_STEPS` (default 14) or ~220k characters of tool output; after that it is told to answer with what it has. Calls in one step run in parallel (max 6); an identical repeated call is refused; tool errors are returned to the model so it can retry differently.
- **Tools:** `list_conversations`, `conversation_overview` (who it is between, counts, busiest months, analysis summary, people), `search_messages` (the `/search` engine: partial words, accents, phrases, `-exclude`, `match=any`, `fuzzy`, `order=oldest|newest`, sender and date filters), `search_meaning` (message-level semantic search), `read_messages` (around a message, or a paged range / newest first), `run_sql` (free-form read-only SQL, see below), `find_full_names` (tallies the capitalised words written next to a name, with who wrote them and a citeable example; solves "full name" questions that plain search buries), `count_messages` (counts with first/last match and breakdown by day, month, year, weekday, hour, sender, chat), `get_events`, `get_entities` (with evidence messages) and `summarize_period` (map-reduce over a long range).
- **Scope is enforced in the tools, not the prompt:** a chat/selection question cannot name, list, search or read another chat (including by message id); a period question clamps every date range and read to the period; every query filters on `user_id`.
- **Citations:** the model cites `[#messageId]`. Only ids it has actually been shown are kept (invented ids are dropped), numbered `[1]`, `[2]`… in order of first use, and stored as source cards (the cited message with one line of context each side and **Open in chat**).
- **Review turn:** after three or more successful tool calls, the model's first draft is sent back with a critical re-read prompt (`ASK_REVIEW=false` turns it off). If the draft admits a gap ("couldn't find / confirm…"), hedges, ignored evidence or leaves something unanswered, the model may call tools again (up to 6 more steps) before the final answer; otherwise it returns the corrected answer. It shows as a `review` step. In a real-data experiment with the name-specific tool removed, adding this persistence took "both full names found" from 2 of 5 runs to 5 of 5, so the investigation habit matters more than any one tool.
- **`run_sql`: free-form, locked-down SQL.** The agent can run one `SELECT` / `WITH … SELECT` over four views (`messages`, `chats`, `events`, `entities`) in schema `ask`. It runs in a `READ ONLY` transaction as the unprivileged role `ask_reader` (migration `0008_ask_sql.sql`), which has `SELECT` on those views and nothing else: no real tables, no users or API keys, no writes. Each view joins `ask_scopes` on a random per-request token (set with `set_config`, removed afterwards), so rows are limited to the asking user and the question's chat / period; a guessed token only yields empty views. `security_barrier` stops filters from running before the scope check. Limits: 200 rows, 8 s, a bound parameter forces the single-statement protocol. Selecting `id` and `body` makes those messages citeable. Tests try 14 escapes (real tables, other users, DML/DDL, stacked statements, `pg_read_file`, widening the token).
- **Evidence-first name search:** `find_full_names` also reports on how many different days a form was used, which name parts were sent as a message of their own (with the eight messages before it, since a lone "Fidalgo" only means something after "what's the last part?"), and likely nickname words (a word present in one form and absent from the same name without it).
- **Chat-style UI:** sending shows your message at once, then a live working card: a one-line narration from the model before each batch of tool calls, and every tool call with a spinner → check (or ✗) and a one-line outcome, plus elapsed time and a **Stop** button. When the answer arrives the card becomes the answer. Answers render a small Markdown subset (bold, italic, code, lists). Not streamed token-by-token yet: the final answer appears whole.
- **Background runs (`ask_runs`, migration `0009`):** `POST /api/ask` stores the question and starts the research detached inside the server process, returning `{threadId, runId}` at once; progress events (`note`, `step` running/done) are appended to `ask_runs.events`. The browser only watches: it polls `GET /api/ask?thread=<id>` (~0.8 s) while a thread is researching, so you can switch threads, open a chat or reload and the run carries on; coming back resumes the live view. One run per thread (409 otherwise); `POST /api/ask/stop {threadId}` aborts it (the question stays). A run marked running that this process doesn't know about (server restart) is reported as "interrupted" and the question can be asked again. The thread list shows a spinner on researching threads (`GET /api/ask?running=1`). Runs do not survive a restart, and they need a long-lived server (not serverless).
- **A thread keeps the scope it started with:** the scope pickers appear only for a new question; follow-ups in an existing thread show the scope in the header and the server ignores any other scope sent with them.
- **Retry:** a thread whose last message is a question with no answer (failed, stopped or interrupted) shows a **Retry** button; it posts `{threadId, retry: true}`, which re-answers that question without adding another copy.
- **Compact citations:** `[1]` markers in the answer are small buttons. Under the answer, two small toggles open **Sources · N** (one line each: number, date, chat, the cited line; click a line or a marker to expand it, **Open** to jump to the message) and **How I found this · N** (the steps trail). **Open** links carry `back=/ask?thread=<id>`.
- **Back links (`src/lib/back.ts`):** links into a chat (Ask sources, search results, media gallery, quick search) carry `?back=<path>`; the chat page shows "← Back to Ask / search results / media" pointing at exactly that page, validated as a same-site path. Without it, "Back" uses browser history, falling back to the Library.
- **Steps trail:** each tool call (name, arguments, one-line outcome) is saved in `ask_messages.steps` and shown under the answer as "How I found this".
- **Memory:** earlier turns are replayed as real turns; assistant turns carry the message ids they cited.
- **Selection:** the selected messages (▶) with four lines of context each side are quoted in the first message; tools stay inside that chat.
- **Model:** `ASK_LLM_PROVIDER` / `ASK_LLM_MODEL` select a model for Ask (it makes many small tool calls, so a stronger tool-calling model pays off); they fall back to `DEFAULT_LLM_*`. OpenAI goes through the Responses API (reasoning models reject function tools on chat completions); Anthropic through Messages tool use. Usage is logged per answer (`ask`, plus `embed-query` / `ask-summary`).
- **Privacy:** the messages the agent reads, and your question, go to the language model; meaning search also sends the query and nearby passage text to the embedding provider. Nothing is sent until you press Ask.

### As built (step 7)

- **Full stack check:** `docker compose up -d --build` runs `db`, `migrate`, `app` and `worker`; `npm run smoke` then checks, without signing in, that health is up, every private page redirects to `/login`, upload and media refuse anonymous requests, and the security headers are present.
- **Security headers** on every page: `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, a restrictive `Permissions-Policy`, and a CSP limited to `frame-ancestors`/`base-uri`/`form-action` (a script CSP would need nonces; not done). `/api/media` sets its own `Content-Security-Policy: sandbox`. `X-Powered-By` is off.
- **Audit result:** every server action calls `requireApprovedUser` or `requireAdmin`; the two route handlers that bypass the proxy (`/api/imports`, `/api/media`) check the session themselves and are covered by tests; every query on user data filters by `user_id` (the tenancy-contract test enforces the column on each table).
- **Not covered:** there is no browser-driven end-to-end test, because sign-in goes through GitHub. The signed-in flows are covered by integration tests against a real Postgres with fake AI providers.

## 11. Screens

See the Figma file (updated for the above):

1. Import — select conversations
2. Library
3. Chat viewer (media, missing media, selection bar, Select period)
4. Admin — users and approvals
5. Ask (scope: All chats / One chat / Selection / Period)

Also needed, not yet drawn: sign-in, "Approval needed", Settings (API keys, models), import progress, analysis progress.

## 12. Environment variables

See `.env.example` (authoritative). Groups: app, Auth.js + GitHub OAuth, admin login, Postgres, local storage paths, `APP_ENCRYPTION_KEY`, provider API keys, default model/embedding settings, `EMBED_DIMS`, analysis tuning.

GitHub OAuth app: homepage `http://localhost:3000`, callback `http://localhost:3000/api/auth/callback/github`.

## 13. Build order

1. **Foundation:** rename, Next.js scaffold (Tailwind, shadcn), compose (`db`, `migrate`, `app`), Drizzle + first migration, MANIFEST + backup scripts, `docs/data-and-migrations.md`.
2. **Auth:** GitHub sign-in, users table + admin trigger, approval flow, `/admin/users`, shared-keys toggle, isolation test harness.
3. **Importer (done):** parser with fixtures, scan, select UI, commit job, dedupe, media storage, back-fill, upload + inbox, worker.
4. **Viewer (done):** library, chat viewer, media route, missing placeholders, keyword search, selection bar.
5. **Analysis (done):** windows, embeddings, extraction, dossier, progress UI; settings + API keys.
6. **Ask (done):** the four scopes, citations, "Explain", usage log.
7. **Hardening (done):** restore drill, smoke tests against the running stack, security headers, route/action audit; old Python app removed in step 1.

Each step ends with something you can run and check against your real backup.


## Search (as built)

- **One page, `/search`**, modes *Words*, *Meaning*, *Words + meaning*; filters: chat, sender, dates. Results are individual messages with highlighted matches, prev/next context and a link to the message in its chat.
- **Words**: matches on `messages.body_norm` (lowercased, accents removed via `f_unaccent`) with a `pg_trgm` GIN index, so partial words work (`hab` finds `hablar`). Syntax: `word` (all must appear), `"phrase"`, `-word` (exclude). Ranking: whole word > word start > substring. When fewer than 3 exact hits, typo-tolerant "similar spellings" are shown (`word_similarity` >= 0.4, terms of 4+ characters).
- **Meaning**: embeds the query, takes the closest ~12 passages, embeds their lines and ranks by cosine, so hits are single messages. This sends the query and those passages' text to the embedding provider. Falls back to Words with a note when no key is available.
- **Both**: reciprocal-rank fusion (k=60) of the two lists.
- **Ask** uses the same keyword engine (`any` mode, stopwords removed) for its keyword retrieval.
