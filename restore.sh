#!/usr/bin/env bash
#
# Tohu POS — restore + deploy on a fresh server
# Run from the project directory (the one containing docker-compose.yml).
#
set -Eeuo pipefail
cd "$(dirname "$0")"

# Load .env
set -a
source ./.env
set +a

# Pick docker command (fall back to sudo if the user is not in the docker group)
if docker info >/dev/null 2>&1; then
  DC=(docker compose)
elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
  DC=(sudo docker compose)
else
  echo "ERROR: no usable docker access" >&2
  exit 1
fi

echo "==> [1/5] Starting database..."
"${DC[@]}" up -d db

echo "==> [2/5] Waiting for db to become healthy..."
for i in $(seq 1 60); do
  status="$("${DC[@]}" ps --format '{{.Health}}' db 2>/dev/null || true)"
  [ "$status" = "healthy" ] && break
  sleep 2
done

echo "==> [3/5] Ensuring app role (${APP_DB_USER}) exists..."
"${DC[@]}" exec -T db psql -v ON_ERROR_STOP=1 \
  -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${APP_DB_USER}') THEN
    CREATE ROLE ${APP_DB_USER} LOGIN PASSWORD '${APP_DB_PASSWORD}';
  ELSE
    ALTER ROLE ${APP_DB_USER} WITH LOGIN PASSWORD '${APP_DB_PASSWORD}';
  END IF;
END
\$\$;
SQL

echo "==> [4/5] Restoring database dump..."
"${DC[@]}" cp tohu_pos.dump db:/tmp/tohu_pos.dump
"${DC[@]}" exec -T db sh -lc '
  export PGPASSWORD="$POSTGRES_PASSWORD"
  pg_restore -h 127.0.0.1 -p 5432 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
    --clean --if-exists --no-owner --no-acl /tmp/tohu_pos.dump
  rm -f /tmp/tohu_pos.dump
'

echo "==> [5/5] Granting privileges to app role..."
"${DC[@]}" exec -T db psql -v ON_ERROR_STOP=1 \
  -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<SQL
GRANT CONNECT ON DATABASE ${POSTGRES_DB} TO ${APP_DB_USER};
GRANT USAGE ON SCHEMA public TO ${APP_DB_USER};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_DB_USER};
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_DB_USER};
ALTER DEFAULT PRIVILEGES FOR ROLE ${POSTGRES_USER} IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP_DB_USER};
ALTER DEFAULT PRIVILEGES FOR ROLE ${POSTGRES_USER} IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO ${APP_DB_USER};
SQL

echo "==> Building + starting backend..."
"${DC[@]}" up -d --build backend

echo
echo "==> Container status:"
"${DC[@]}" ps
echo
echo "DONE. Backend is bound to 127.0.0.1:3000"
