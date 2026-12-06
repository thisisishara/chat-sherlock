# chat-sherlock

Import Snapchat data backups, browse 1:1 chats with their media, and ask questions about them. Local, multi-user, invite-only (GitHub sign-in, admin approval).

Status: **steps 1–2 done** (foundation; GitHub sign-in with admin approval). Importer, viewer, analysis and Ask follow the plan in [docs/design.md](docs/design.md).

## Requirements

Docker Desktop, Node 22+.

## Run

```bash
cp .env.example .env     # fill in AUTH_GITHUB_ID / AUTH_GITHUB_SECRET and provider keys
docker compose up -d --build
open http://localhost:3000
```

`/api/health` reports database, pgvector and schema versions.

## Sign-in

Create a GitHub OAuth app (Settings → Developer settings → OAuth Apps) with homepage `http://localhost:3000` and callback `http://localhost:3000/api/auth/callback/github`, put its id and secret in `.env`, and restart. `thisisishara` is always admin and approved; everyone else lands on "Approval needed" until approved at `/admin/users`.

## Importing a backup

Request your data from Snapchat (Settings → My Data, JSON format) and open **Import**. Either upload the `.zip` in the browser or drop it in `.local/inbox/` and press Scan (better for multi‑GB files). Pick conversations, import. Importing a newer backup later only adds new messages and links media that was missing before. Group chats are skipped. Details: [docs/snapchat-export-format.md](docs/snapchat-export-format.md).

For a quick check against a scratch database: `npm run dev:import -- /path/to/backup.zip` (prints counts only).

## Analysis and search

**Ask** is a research agent: it searches, counts and reads your chats with tools (exact words, meaning, date ranges, events, people), and cites the exact messages. Set `ASK_LLM_MODEL` for a stronger model than the bulk analysis uses; the answer's *How I found this* shows every step.

**Search** (sidebar) finds individual messages: partial words, accent/case-insensitive, `"phrases"`, `-exclude`, typo suggestions, plus *Meaning* mode (needs an indexed chat; sends the query and nearby passages to your provider).

Open a chat → **Analysis**. *Index for search* embeds the chat so the search box's **Meaning** mode works; *Full analysis* also extracts events, people and places and keeps a dossier. Both send the chat's text to your provider after you confirm. Set `OPENAI_API_KEY` (and `DEFAULT_LLM_MODEL` for full analysis) in `.env`, or add your own key under **Settings**.

## Develop

```bash
npm install
npm run db:up            # just the database
npm run db:migrate       # apply drizzle/*.sql
npm run dev              # http://localhost:3000
npm run worker           # in a second terminal: runs import jobs (compose does this in the `worker` service)
npm run check            # lint + typecheck + tests (tests use a throwaway <db>_test database)
npm run smoke            # black-box checks against the running docker stack
```

## Your data

Everything persistent is under `.local/` (gitignored): Postgres data, media, backups. See [docs/data-and-migrations.md](docs/data-and-migrations.md) for pinned versions, backup/restore and how to upgrade Postgres.

```bash
npm run db:backup
npm run db:restore -- .local/backups/<timestamp>
```
