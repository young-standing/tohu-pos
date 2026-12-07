# Tohu POS — migration bundle

This is the complete Tohu POS system, packaged for deployment on a new server.

## Contents
- `docker-compose.yml` — Postgres 16 + Node.js backend
- `.env` — secrets/config (Postgres passwords, JWT secret)
- `backend/` — Fastify API source (built into an image)
- `migrations/` — schema history (for reference; the DB is restored from the dump)
- `scripts/backup-postgres.sh` — nightly backup script (keep using it on the new server)
- `tohu_pos.dump` — full live database (custom-format pg_dump, taken at migration time)
- `restore.sh` — one-shot restore + deploy

## Deploy on the new server
1. Copy this whole directory to the target, e.g. `/opt/tohu-pos`.
2. `cd /opt/tohu-pos && chmod +x restore.sh && ./restore.sh`

The script:
- starts Postgres, waits for health
- creates the `tohu_app` role (used by the backend)
- restores the dump
- grants table/sequence privileges to `tohu_app`
- builds and starts the backend (binds `127.0.0.1:3000`)

## After deploy
- Set up the nightly backup (cron): `0 3 * * * /opt/tohu-pos/scripts/backup-postgres.sh`
- Point any reverse proxy / Cloudflare Tunnel at `127.0.0.1:3000`.
