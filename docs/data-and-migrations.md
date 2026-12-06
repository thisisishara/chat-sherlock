# Data and migrations

Your data lives in `.local/` (untracked). This file records exactly what produced it so it can be migrated later.

## Pinned versions

| Component | Version | Notes |
| --- | --- | --- |
| PostgreSQL | **17.12** (Debian 17.12-1.pgdg12+1) | major 17 |
| pgvector | **0.8.7** | `create extension vector` in `0001_baseline.sql` |
| unaccent, pg_trgm | contrib | `0006_search.sql`; also adds `f_unaccent`, replaces `messages.body_tsv` with generated `body_norm` + trigram index |
| DB image | `pgvector/pgvector:pg17@sha256:b513c48566e4777cd3370451400000c78eda6a08131d68f4c31d4a76f27bd8fd` | resolved 2026-12-06, set as `PG_IMAGE` in `.env` |
| Node | 22 (Docker `node:22-bookworm-slim`) | |
| Embedding dims | `EMBED_DIMS=1536` (default) | fixed per vector column |

Update this table whenever `PG_IMAGE`, the Node base image or `EMBED_DIMS` changes.

## Layout

```
.local/
  storage/
    postgres/17/     Postgres data directory (PGDATA). The major version is part of the path.
    media/           content-addressed media (added with the importer)
    staging/         temporary uploads, deleted after import
    MANIFEST.json    versions that produced this data (written by migrate + app start)
  backups/<ts>/      db.dump (pg_dump -Fc) + MANIFEST.json copy
```

`MANIFEST.json` fields: `app_version`, `schema_version` (last applied migration), `postgres_major`, `postgres_version`, `postgres_image`, `pgvector_version`, `embed_dims`, `created_at`, `last_started_at`.

The app and the migrator **refuse to start** if the server's Postgres major differs from the manifest, or if `EMBED_DIMS` differs from the stored value.

## Schema migrations

- Plain SQL files in `drizzle/`, applied in filename order by `scripts/migrate.ts`.
- Forward-only. Each file runs in a transaction; its sha256 is stored in `schema_migrations`. Editing an applied file is an error: add a new one.
- Docker: the `migrate` service runs before `app`. Host: `npm run db:migrate`.

## Backup and restore

```bash
npm run db:backup                      # database dump + MANIFEST.json -> .local/backups/<timestamp>/
npm run db:backup -- --media           # ...and media.tar (media files never change, one copy is enough)
npm run db:restore -- .local/backups/<ts>            # REPLACES the live database (asks first)
npm run db:restore -- .local/backups/<ts> --media    # also unpacks media.tar into .local/storage
RESTORE_DB=drill npm run db:restore -- .local/backups/<ts>   # restore into a new scratch database instead
```

What a backup holds: everything in Postgres (messages, embeddings and their HNSW indexes, events, dossiers, Ask threads, usage, **encrypted** API keys). It does not hold `.env`: keep `APP_ENCRYPTION_KEY` safe, because without it the stored user API keys cannot be decrypted (everything else still works; users just re-enter their keys). For a cold full backup, `docker compose stop` and copy `.local/`.

**Restore drill** (run it once in a while, and before any Postgres upgrade): back up with `--media`, restore into a scratch database with `RESTORE_DB=drill`, compare row counts with the live database, then `drop database drill`. Last run (2026-12-06): 248,289 messages, 2 conversations, 9 media rows, 5,157 embedded passages and the vector index all matched.

## Upgrading Postgres to a new major (e.g. 17 → 18)

Never start a newer image on an old data directory.

1. `npm run db:backup`.
2. `docker compose down`.
3. Change the `db` image and the volume path to `./.local/storage/postgres/18`.
4. `docker compose up -d db`, then `npm run db:restore -- .local/backups/<ts> --yes`.
5. Move `.local/storage/MANIFEST.json` aside (it records major 17 and would block startup), then `docker compose up -d`; the migrator writes a new manifest.
6. Keep `postgres/17` until you have verified the new database.

## Changing the embedding model or size

Vectors are tied to `EMBED_DIMS`. Changing it requires a migration that adds a new vector column and a re-embed job; raw messages are never modified.

## Ask's read-only SQL role

`0008_ask_sql.sql` creates the login-less role `ask_reader`, the `ask` schema (views over messages, chats, events, entities) and the `ask_scopes` table. **Roles live in the cluster, not in the database**, so a `pg_dump` does not carry `ask_reader`: `scripts/db-restore.sh` recreates it before restoring, and the migration is idempotent about it. If you restore by hand into a fresh cluster, run `create role ask_reader nologin;` first.

## Ask runs

`0009_ask_runs.sql` adds `ask_runs`: one row per background Ask answer (status `running|done|error|stopped`, the progress `events` as JSON, the resulting `message_id`). A partial unique index allows one running run per thread. The row is only a progress record; the work itself runs in the app process, so a restart leaves rows stuck in `running`, which are reported as interrupted the next time they are read. It cascades with the thread and the user, and holds no message contents beyond the tool-call summaries that are also saved with the answer.
