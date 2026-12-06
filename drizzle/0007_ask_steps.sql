-- What the Ask agent did to reach an answer (tool, arguments, outcome), shown under the answer.
alter table ask_messages add column steps jsonb not null default '[]';
