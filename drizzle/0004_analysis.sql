-- 0004_analysis: API keys, search windows + embeddings, extracted events/entities, dossiers, usage.
-- Vector columns use 1536 dims = EMBED_DIMS (guarded by MANIFEST.json). See docs/data-and-migrations.md.

create table user_api_keys (
  user_id    uuid not null references users (id) on delete cascade,
  provider   text not null check (provider in ('openai', 'anthropic')),
  ciphertext bytea not null,
  iv         bytea not null,
  tag        bytea not null,
  created_at timestamptz not null default now(),
  primary key (user_id, provider)
);

-- A window is a run of consecutive text messages (split on time gaps / size). It is the unit we embed and cite.
create table windows (
  id              bigint generated always as identity primary key,
  user_id         uuid   not null references users (id) on delete cascade,
  conversation_id uuid   not null references conversations (id) on delete cascade,
  message_ids     bigint[] not null,
  start_ms        bigint not null,
  end_ms          bigint not null,
  text            text   not null,
  chars           integer not null,
  embedding       vector(1536),
  embed_model     text,
  extracted_at    timestamptz,
  created_at      timestamptz not null default now()
);
create index windows_conversation on windows (conversation_id, start_ms);
create index windows_user on windows (user_id);
create index windows_pending_embed on windows (conversation_id) where embedding is null;
create index windows_pending_extract on windows (conversation_id) where extracted_at is null;
create index windows_embedding on windows using hnsw (embedding vector_cosine_ops);

create table events (
  id                 bigint generated always as identity primary key,
  user_id            uuid not null references users (id) on delete cascade,
  conversation_id    uuid not null references conversations (id) on delete cascade,
  occurred_at        timestamptz,
  title              text not null,
  summary            text not null,
  source_message_ids bigint[] not null default '{}',
  embedding          vector(1536),
  created_at         timestamptz not null default now()
);
create index events_conversation on events (conversation_id, occurred_at);
create index events_user on events (user_id);
create index events_embedding on events using hnsw (embedding vector_cosine_ops);

create table entities (
  id                 bigint generated always as identity primary key,
  user_id            uuid not null references users (id) on delete cascade,
  conversation_id    uuid not null references conversations (id) on delete cascade,
  kind               text not null,
  name               text not null,
  attributes         jsonb not null default '{}',
  source_message_ids bigint[] not null default '{}',
  created_at         timestamptz not null default now()
);
create unique index entities_identity on entities (conversation_id, kind, lower(name));
create index entities_user on entities (user_id);

create table dossiers (
  conversation_id uuid primary key references conversations (id) on delete cascade,
  user_id         uuid not null references users (id) on delete cascade,
  global_model    jsonb not null default '{}',
  updated_at      timestamptz not null default now()
);
create index dossiers_user on dossiers (user_id);

-- One row per conversation: what has been processed and what is running now.
create table analysis_state (
  conversation_id    uuid primary key references conversations (id) on delete cascade,
  user_id            uuid not null references users (id) on delete cascade,
  watermark_message_id bigint not null default 0,   -- messages with id <= this are windowed
  status             text not null default 'idle' check (status in ('idle', 'queued', 'running', 'completed', 'failed')),
  depth              text check (depth in ('index', 'full')),
  progress           jsonb,
  error              text,
  last_run_at        timestamptz,
  updated_at         timestamptz not null default now()
);
create index analysis_state_user on analysis_state (user_id);

create table usage_log (
  id            bigint generated always as identity primary key,
  user_id       uuid not null references users (id) on delete cascade,
  provider      text not null,
  model         text not null,
  kind          text not null,       -- embed | extract | dossier | ask | ...
  key_source    text not null,       -- own | shared
  input_tokens  integer not null default 0,
  output_tokens integer not null default 0,
  cost_usd      numeric(12, 6),
  created_at    timestamptz not null default now()
);
create index usage_log_user on usage_log (user_id, created_at desc);
