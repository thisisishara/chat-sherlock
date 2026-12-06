# chat-sherlock

Read `docs/design.md` before changing behaviour; `docs/data-and-migrations.md` before touching the DB, storage or Docker.

- Next.js 16 App Router, TypeScript, Tailwind v4, shadcn (base-nova). This Next.js has breaking changes: check `node_modules/next/dist/docs/` before using an API (e.g. `middleware` is now `proxy`).
- Postgres 17 + pgvector via Docker. Schema changes = a new numbered SQL file in `drizzle/`; never edit an applied one.
- Every user-owned row has `user_id`; all queries go through the data layer in `src/server/` with a required user id.
- Group chats are out of scope. Never log or commit message contents; `.local/` and `.env` are untracked.
- Checks: `npm run lint && npm run typecheck && npm test`.
