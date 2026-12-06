-- 0005_ask: Ask threads and messages. Sources are stored per answer so the UI can show cards and jump to messages.

create table ask_threads (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users (id) on delete cascade,
  title      text not null,
  scope      jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index ask_threads_user on ask_threads (user_id, updated_at desc);

create table ask_messages (
  id         bigint generated always as identity primary key,
  thread_id  uuid not null references ask_threads (id) on delete cascade,
  user_id    uuid not null references users (id) on delete cascade,
  role       text not null check (role in ('user', 'assistant')),
  content    text not null,
  scope      jsonb,                 -- the scope this question was asked with (user rows)
  sources    jsonb not null default '[]',
  provider   text,
  model      text,
  key_source text,
  usage      jsonb,
  created_at timestamptz not null default now()
);
create index ask_messages_thread on ask_messages (thread_id, id);
create index ask_messages_user on ask_messages (user_id);
