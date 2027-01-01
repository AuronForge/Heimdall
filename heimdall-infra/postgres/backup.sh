#!/usr/bin/env bash
set -euo pipefail

CONTAINER_NAME="${CONTAINER_NAME:-heimdall-postgres}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"

mkdir -p "$BACKUP_DIR"

for DB in zitadel heimdall; do
  OUT_FILE="${BACKUP_DIR}/${DB}_${TIMESTAMP}.sql.gz"
  echo "[BACKUP] Dumping database '${DB}' to ${OUT_FILE}..."
  docker exec "$CONTAINER_NAME" pg_dump -U postgres -d "$DB" --clean --if-exists | gzip > "$OUT_FILE"
  echo "[OK] Created ${OUT_FILE}"
done

find "$BACKUP_DIR" -name "*.sql.gz" -type f -mtime "+${RETENTION_DAYS}" -delete
echo "[DONE] Backup completed (retention: ${RETENTION_DAYS} days)."
