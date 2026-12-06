#!/usr/bin/env bash
# Restore a dump produced by db-backup.sh into the running db service.
# Usage: npm run db:restore -- .local/backups/<timestamp> [--yes] [--media]
#   RESTORE_DB=scratch  restores into a different (new) database instead of replacing the live one: use it for drills.
#   --media             also unpacks media.tar into .local/storage (existing files are overwritten with identical content).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PATH:/Applications/Docker.app/Contents/Resources/bin"
set -a; source .env; set +a

src="${1:?usage: db-restore.sh <backup dir or db.dump> [--yes] [--media]}"
dir="$src"; [ -d "$src" ] && src="$src/db.dump" || dir="$(dirname "$src")"
[ -f "$src" ] || { echo "not found: $src" >&2; exit 1; }
target="${RESTORE_DB:-$POSTGRES_DB}"
args=" ${*:2} "

if [ "$target" = "$POSTGRES_DB" ] && [[ "$args" != *" --yes "* ]]; then
  read -r -p "This REPLACES the contents of database '$POSTGRES_DB' with $src. Continue? [y/N] " ans
  [ "$ans" = "y" ] || { echo "aborted"; exit 1; }
fi
if [ "$target" != "$POSTGRES_DB" ]; then
  docker compose exec -T db psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "create database \"$target\""
fi
# Roles are not part of a database dump; the Ask agent's read-only role must exist before its grants are restored.
docker compose exec -T db psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname = 'ask_reader') then create role ask_reader nologin; end if; end \$\$"
docker compose exec -T db pg_restore -U "$POSTGRES_USER" -d "$target" --clean --if-exists --no-owner < "$src"
echo "Restored $src into database '$target'"
if [[ "$args" == *" --media "* ]] && [ -f "$dir/media.tar" ]; then
  tar -C .local/storage -xf "$dir/media.tar"
  echo "Media restored from $dir/media.tar"
fi
