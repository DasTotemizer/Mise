#!/bin/bash
# Starts a throwaway Mise server for the end-to-end tests: fresh database, built web app.
set -e
DB=${E2E_DATABASE:-mise_e2e}
PGURL=${E2E_PG:-postgres://postgres@127.0.0.1:5432}
psql "$PGURL/postgres" -q -c "drop database if exists $DB with (force)" -c "create database $DB"
DATA=$(mktemp -d)
cd "$(dirname "$0")/../apps/server"
exec env DATABASE_URL="$PGURL/$DB" DATA_DIR="$DATA" MISE_SECRET_KEY=e2e-secret-key-e2e-secret-key-123456 PORT=${E2E_PORT:-3200} DISABLE_JOBS=1 \
  WEB_DIST="$(cd ../web && pwd)/dist" npx tsx src/main.ts
