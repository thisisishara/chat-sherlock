-- 0006_search: accent-insensitive, partial-word and typo-tolerant message search.
-- Replaces the word-only tsvector (body_tsv) with a normalised copy of the text + a trigram index.

create extension if not exists unaccent;
create extension if not exists pg_trgm;

-- unaccent() is only STABLE; generated columns and indexes need IMMUTABLE. The dictionary is fixed, so this is safe.
create function f_unaccent(text) returns text
  language sql immutable parallel safe strict
  as $$ select public.unaccent('public.unaccent'::regdictionary, $1) $$;

-- Escape a literal for use inside LIKE / a regular expression.
create function f_like_escape(text) returns text
  language sql immutable parallel safe strict
  as $$ select replace(replace(replace($1, '\', '\\'), '%', '\%'), '_', '\_') $$;

create function f_regex_escape(text) returns text
  language sql immutable parallel safe strict
  as $$ select regexp_replace($1, '([.*+?^${}()|\[\]\\])', '\\\1', 'g') $$;

alter table messages drop column body_tsv;  -- also drops messages_body_tsv

alter table messages
  add column body_norm text generated always as (lower(f_unaccent(coalesce(body, '')))) stored;

-- Serves LIKE '%part%', prefix/suffix matches and fuzzy (<%) lookups.
create index messages_body_trgm on messages using gin (body_norm gin_trgm_ops);
