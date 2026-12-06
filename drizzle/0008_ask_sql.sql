-- Read-only SQL for the Ask agent, locked to what one question may see.
--
-- The agent's queries run as the unprivileged role `ask_reader`, which can read ONLY the views in schema `ask`.
-- Each view joins `ask_scopes` on a random per-request token, so it returns just that user's rows, narrowed to the
-- question's chat / period. The role has no privilege on any real table (users, api keys, ...), so there is nothing
-- else to reach, and it cannot write.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'ask_reader') then
    create role ask_reader nologin;
  end if;
  execute format('grant ask_reader to %I', current_user);
end $$;

create table ask_scopes (
  token           uuid primary key,
  user_id         uuid not null references users (id) on delete cascade,
  conversation_id uuid,
  from_ms         bigint,
  to_ms           bigint,
  created_at      timestamptz not null default now()
);
create index ask_scopes_created on ask_scopes (created_at);

create schema ask;

create view ask.chats with (security_barrier = true) as
  select c.id, c.display_name as name, c.counterpart_username as username, c.message_count,
         c.first_message_at, c.last_message_at
  from conversations c
  join ask_scopes s on s.token = nullif(current_setting('ask.token', true), '')::uuid
  where c.user_id = s.user_id and (s.conversation_id is null or c.id = s.conversation_id);

create view ask.messages with (security_barrier = true) as
  select m.id, m.conversation_id, c.display_name as chat,
         case when m.sender_is_me then 'me' else 'them' end as sender,
         m.sent_at, m.sent_at_ms, m.kind, m.body, m.body_norm, m.is_saved
  from messages m
  join ask_scopes s on s.token = nullif(current_setting('ask.token', true), '')::uuid
  join conversations c on c.id = m.conversation_id and c.user_id = s.user_id
  where m.user_id = s.user_id
    and (s.conversation_id is null or m.conversation_id = s.conversation_id)
    and (s.from_ms is null or m.sent_at_ms >= s.from_ms)
    and (s.to_ms is null or m.sent_at_ms < s.to_ms);

create view ask.events with (security_barrier = true) as
  select e.id, e.conversation_id, c.display_name as chat, e.occurred_at, e.title, e.summary, e.source_message_ids
  from events e
  join ask_scopes s on s.token = nullif(current_setting('ask.token', true), '')::uuid
  join conversations c on c.id = e.conversation_id and c.user_id = s.user_id
  where e.user_id = s.user_id
    and (s.conversation_id is null or e.conversation_id = s.conversation_id)
    and (s.from_ms is null or e.occurred_at >= to_timestamp(s.from_ms / 1000.0))
    and (s.to_ms is null or e.occurred_at < to_timestamp(s.to_ms / 1000.0));

create view ask.entities with (security_barrier = true) as
  select e.id, e.conversation_id, c.display_name as chat, e.kind, e.name, e.attributes, e.source_message_ids
  from entities e
  join ask_scopes s on s.token = nullif(current_setting('ask.token', true), '')::uuid
  join conversations c on c.id = e.conversation_id and c.user_id = s.user_id
  where e.user_id = s.user_id and (s.conversation_id is null or e.conversation_id = s.conversation_id);

grant usage on schema ask to ask_reader;
grant select on ask.chats, ask.messages, ask.events, ask.entities to ask_reader;
