-- 0001_baseline: extensions and app metadata.
-- Domain tables (users, conversations, messages, ...) arrive in later migrations.
create extension if not exists vector;

create table app_meta (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

insert into app_meta (key, value)
values ('created_by', to_jsonb('snap-sherlock'::text));
