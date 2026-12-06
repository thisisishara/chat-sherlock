-- 0010_import_platform: which export format an import was read with (adapter id).
-- Existing rows were all Snapchat backups. New platforms extend the check in a later migration.

alter table imports
  add column platform text not null default 'snapchat'
  check (platform in ('snapchat', 'generic'));
