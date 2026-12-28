#!/bin/bash
# Local-only checks for the road to opening (migrations 115/116). Builds a scratch database, loads the hospital test business,
# runs every migration, then runs the API checks against a throw-away server. Never touches the live database.
#   NETWORK_CHECK_ADMIN_URL=postgres://postgres:pw@localhost/postgres npm run network:check
set -e
cd "$(dirname "$0")/.."
ADMIN="${NETWORK_CHECK_ADMIN_URL:-postgres://postgres:pw@localhost:5432/postgres}"
case "$ADMIN" in *localhost*|*127.0.0.1*) ;; *) echo "Refusing: the admin URL must be localhost"; exit 2;; esac
BASE="${ADMIN%/*}"
export DATABASE_SSL=false JWT_SECRET=network-check-secret-network-check-secret
# The checks need the seeded accounts; the scratch database gets throw-away passwords.
for v in SUPERADMIN_PASSWORD SEED_DEFAULT_PASSWORD OWNER_PASSWORD; do export "$v=$(node -e "console.log(require('crypto').randomBytes(18).toString('base64'))")"; done
run() {  # a fresh database, migrations 001-115, the hospital test data (111 and 113 again), then 116 and a check
  psql "$ADMIN" -qc "DROP DATABASE IF EXISTS th_netcheck" -c "CREATE DATABASE th_netcheck"
  export DATABASE_URL="$BASE/th_netcheck" NETWORK_CHECK_DATABASE_URL="$BASE/th_netcheck"
  mv src/migrations/116_hospital_network_data.sql /tmp/116.keep
  mv src/migrations/117_hospital_network_repair.sql /tmp/117.keep
  trap 'mv /tmp/116.keep src/migrations/116_hospital_network_data.sql 2>/dev/null || true; mv /tmp/117.keep src/migrations/117_hospital_network_repair.sql 2>/dev/null || true' EXIT
  node src/migrations/run.js >/dev/null
  psql "$DATABASE_URL" -q -f scripts/hospital-test-setup.sql -c "ALTER SEQUENCE todos_id_seq RESTART WITH 5000"
  psql "$DATABASE_URL" -qc "DELETE FROM migrations WHERE filename IN ('111_hospital_departments.sql','113_hospital_phase1_data.sql')"
  node src/migrations/run.js >/dev/null
  mv /tmp/116.keep src/migrations/116_hospital_network_data.sql; mv /tmp/117.keep src/migrations/117_hospital_network_repair.sql; trap - EXIT
  node src/migrations/run.js | grep -E "117 programme|Record item|expected phase 1|not found" || true   # 116, then the repair 117
  psql "$DATABASE_URL" -qc "UPDATE users SET must_change_password = FALSE"
  echo "== $1"; node "src/scripts/networkCheck/$1.js"
}
for part in ${@:-road departments partF partH}; do run "$part"; done   # all four, or the ones named: bash scripts/network-check.sh partH
