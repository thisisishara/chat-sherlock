#!/usr/bin/env bash
# Dump the database (custom format) plus MANIFEST.json into .local/backups/<timestamp>/.
# Usage: npm run db:backup [-- --media]
# --media also archives .local/storage/media (can be large; media files never change, so one copy is enough).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PATH:/Applications/Docker.app/Contents/Resources/bin"
set -a; source .env; set +a

out=".local/backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$out"
docker compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > "$out/db.dump"
cp .local/storage/MANIFEST.json "$out/MANIFEST.json" 2>/dev/null || true
echo "Database: $out/db.dump ($(du -h "$out/db.dump" | cut -f1))"
if [ "${1:-}" = "--media" ] && [ -d .local/storage/media ]; then
  tar -C .local/storage -cf "$out/media.tar" media
  echo "Media:    $out/media.tar ($(du -h "$out/media.tar" | cut -f1))"
fi
