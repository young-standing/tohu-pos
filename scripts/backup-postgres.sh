#!/usr/bin/env bash

set -Eeuo pipefail

SCRIPT_DIR="$(
  cd "$(dirname "${BASH_SOURCE[0]}")"
  pwd
)"

PROJECT_DIR="$(
  cd "$SCRIPT_DIR/.."
  pwd
)"

BACKUP_DIR="$PROJECT_DIR/backups/postgres"

cd "$PROJECT_DIR"

mkdir -p "$BACKUP_DIR"

TIMESTAMP=$(date '+%Y%m%d_%H%M%S')

BACKUP_NAME="tohu_pos_${TIMESTAMP}.dump"

BACKUP_FILE="$BACKUP_DIR/$BACKUP_NAME"

CONTAINER_FILE="/tmp/$BACKUP_NAME"


# -----------------------------------------------------
# Docker command
# -----------------------------------------------------

if docker info >/dev/null 2>&1; then

  DOCKER=(docker)

elif [ "$(id -u)" -eq 0 ]; then

  DOCKER=(docker)

elif command -v sudo >/dev/null 2>&1; then

  DOCKER=(sudo docker)

else

  echo "ERROR: Docker access is unavailable."
  exit 1

fi


cleanup() {

  "${DOCKER[@]}" compose exec -T db \
    rm -f "$CONTAINER_FILE" \
    >/dev/null 2>&1 || true

}

trap cleanup EXIT


echo "======================================"
echo "Tohu POS PostgreSQL Backup"
echo "======================================"

echo "1/4 Creating database dump..."


"${DOCKER[@]}" compose exec -T db \
sh -lc '
  export PGPASSWORD="$POSTGRES_PASSWORD"
  export PGCONNECT_TIMEOUT=5

  timeout 300s pg_dump \
    -h 127.0.0.1 \
    -p 5432 \
    -U "$POSTGRES_USER" \
    -d "$POSTGRES_DB" \
    --format=custom \
    --no-owner \
    --no-acl \
    --lock-wait-timeout=10s \
    --file="$1"
' sh "$CONTAINER_FILE"


echo "2/4 Verifying dump inside PostgreSQL container..."


"${DOCKER[@]}" compose exec -T db \
pg_restore \
  --list \
  "$CONTAINER_FILE" \
  >/dev/null


echo "3/4 Copying backup to host..."


"${DOCKER[@]}" compose cp \
"db:$CONTAINER_FILE" \
"$BACKUP_FILE"


if [ ! -s "$BACKUP_FILE" ]; then
  echo "ERROR: Backup file is empty."
  rm -f "$BACKUP_FILE"
  exit 1
fi


chmod 600 "$BACKUP_FILE" 2>/dev/null || true


echo "4/4 Creating checksum..."


sha256sum "$BACKUP_FILE" \
  > "${BACKUP_FILE}.sha256"


# Keep only backups from the last 14 days.
find "$BACKUP_DIR" \
  -type f \
  \( \
    -name 'tohu_pos_*.dump' \
    -o \
    -name 'tohu_pos_*.dump.sha256' \
  \) \
  -mtime +14 \
  -delete


echo
echo "BACKUP SUCCESSFUL"
echo
echo "File:"
echo "$BACKUP_FILE"
echo
ls -lh "$BACKUP_FILE"
