-- An Ask answer is researched in the background; its progress is stored here so any page (or a reload, or another
-- thread's view) can show it live. One running run per thread.
create table ask_runs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users (id) on delete cascade,
  thread_id   uuid not null references ask_threads (id) on delete cascade,
  status      text not null default 'running' check (status in ('running', 'done', 'error', 'stopped')),
  events      jsonb not null default '[]',   -- the progress events (notes, tool calls running/done), in order
  error       text,
  message_id  bigint,                         -- the stored answer, when done
  started_at  timestamptz not null default now(),
  finished_at timestamptz
);
create unique index ask_runs_one_running on ask_runs (thread_id) where status = 'running';
create index ask_runs_thread on ask_runs (thread_id, started_at desc);
create index ask_runs_user on ask_runs (user_id);
