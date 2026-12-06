-- 0003_import: backups, conversations, messages, media, background jobs.
-- Every table carries user_id -> users(id) (enforced by tests/db/tenancy-contract.test.ts).

create table imports (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(id) on delete cascade,
  filename      text not null,
  source        text not null check (source in ('upload', 'inbox')),
  file_path     text,                      -- absolute path inside the container; null once cleaned up
  size_bytes    bigint,
  status        text not null default 'uploaded'
                check (status in ('uploading','uploaded','scanning','scanned','importing','completed','failed')),
  scan          jsonb,                     -- scan result shown in the selection UI
  selection     jsonb,                     -- conversation keys chosen for import
  progress      jsonb,                     -- {phase, done, total, label}
  stats         jsonb,                     -- final per-conversation counts
  error         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  completed_at  timestamptz
);
create index imports_user_created on imports (user_id, created_at desc);

create table conversations (
  id                    uuid primary key default gen_random_uuid(),
  user_id               uuid not null references users(id) on delete cascade,
  key                   text not null,       -- Snapchat conversation key (the other person's username)
  display_name          text not null,
  counterpart_username  text not null,
  first_message_at      timestamptz,
  last_message_at       timestamptz,
  message_count         integer not null default 0,
  created_at            timestamptz not null default now(),
  unique (user_id, key)
);

create table messages (
  id               bigint generated always as identity primary key,
  user_id          uuid not null references users(id) on delete cascade,
  conversation_id  uuid not null references conversations(id) on delete cascade,
  sent_at          timestamptz not null,
  sent_at_ms       bigint not null,
  sender_is_me     boolean not null,
  sender_username  text not null,
  kind             text not null check (kind in ('text','media','voice','sticker','share','status','other')),
  media_type       text not null,            -- raw Snapchat "Media Type"
  body             text,
  is_saved         boolean not null default false,
  -- sha256(conversation key | sender | ms | media type | content | occurrence ordinal)
  content_hash     bytea not null,
  first_import_id  uuid references imports(id) on delete set null,
  body_tsv         tsvector generated always as (to_tsvector('simple', coalesce(body, ''))) stored,
  unique (conversation_id, content_hash)
);
create index messages_conv_time on messages (conversation_id, sent_at_ms, id);
create index messages_user on messages (user_id);
create index messages_body_tsv on messages using gin (body_tsv);

create table media (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references users(id) on delete cascade,
  sha256            text not null,
  mime              text not null,
  ext               text not null,
  bytes             bigint not null,
  storage_path      text not null,           -- relative to LOCAL_STORAGE_DIR
  original_name     text not null,
  first_import_id   uuid references imports(id) on delete set null,
  created_at        timestamptz not null default now(),
  unique (user_id, sha256)
);

-- A message references media by Snapchat media id; media_id stays NULL until a backup contains the file.
create table message_media (
  message_id     bigint not null references messages(id) on delete cascade,
  snap_media_id  text not null,
  user_id        uuid not null references users(id) on delete cascade,
  media_id       uuid references media(id) on delete set null,
  primary key (message_id, snap_media_id)
);
create index message_media_unlinked on message_media (user_id, snap_media_id) where media_id is null;

create table conversation_imports (
  import_id        uuid not null references imports(id) on delete cascade,
  conversation_id  uuid not null references conversations(id) on delete cascade,
  user_id          uuid not null references users(id) on delete cascade,
  new_messages     integer not null default 0,
  existing_messages integer not null default 0,
  new_media        integer not null default 0,
  primary key (import_id, conversation_id)
);

create table jobs (
  id           bigint generated always as identity primary key,
  user_id      uuid not null references users(id) on delete cascade,
  kind         text not null,
  payload      jsonb not null default '{}',
  status       text not null default 'queued' check (status in ('queued','running','done','failed')),
  attempts     integer not null default 0,
  error        text,
  run_at       timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  created_at   timestamptz not null default now()
);
create index jobs_queue on jobs (run_at, id) where status = 'queued';
