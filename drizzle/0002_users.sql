-- 0002_users: GitHub-authenticated, admin-approved users.
-- Access rules live in the database (see trigger) so no app bug can bypass them.

create type user_role as enum ('admin', 'user');
create type approval_status as enum ('pending', 'approved', 'denied');

create table users (
  id               uuid primary key default gen_random_uuid(),
  github_id        text not null unique,
  github_login     text not null,
  name             text,
  avatar_url       text,
  role             user_role not null default 'user',
  approval_status  approval_status not null default 'pending',
  -- Admin-controlled: may this user's LLM/embedding calls use the server keys in .env?
  use_shared_keys  boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  last_seen_at     timestamptz
);

create unique index users_github_login_lower_key on users (lower(github_login));

-- Rules:
--   * GitHub login "thisisishara" is always admin, approved, and allowed shared keys.
--   * No other row may be admin.
create function enforce_user_access() returns trigger
language plpgsql as $$
begin
  if lower(new.github_login) = 'thisisishara' then
    new.role := 'admin';
    new.approval_status := 'approved';
    new.use_shared_keys := true;
  elsif new.role = 'admin' then
    raise exception 'only the GitHub user "thisisishara" can be admin'
      using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger users_enforce_access
  before insert or update on users
  for each row execute function enforce_user_access();
