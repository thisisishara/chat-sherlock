-- 0011_merge_conversations: merging one chat into another.
--
-- conversation_aliases: after chat A is merged into B, A's import key points at B, so importing A's export again
-- adds to B (and dedupes against the moved messages) instead of re-creating A. Deleting B removes its aliases.
--
-- analysis_state.backlog_message_ids: messages moved into an already-analysed chat can have ids below its watermark.
-- They are listed here so the next analysis run windows them; the run clears the list.

create table conversation_aliases (
  user_id          uuid not null references users (id) on delete cascade,
  key              text not null,
  conversation_id  uuid not null references conversations (id) on delete cascade,
  created_at       timestamptz not null default now(),
  primary key (user_id, key)
);
create index conversation_aliases_conversation on conversation_aliases (conversation_id);

alter table analysis_state add column backlog_message_ids bigint[] not null default '{}';
