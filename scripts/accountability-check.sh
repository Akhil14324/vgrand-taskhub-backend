#!/bin/bash
# Local-only checks for daily accountability (migration 118 on). Builds a scratch database, runs every migration and
# drives the jobs with a set clock and the API with real requests. Never touches the live database.
#   ACCOUNTABILITY_CHECK_ADMIN_URL=postgres://postgres:pw@localhost:5432/postgres npm run accountability:check
set -e
cd "$(dirname "$0")/.."
ADMIN="${ACCOUNTABILITY_CHECK_ADMIN_URL:-postgres://postgres:pw@localhost:5432/postgres}"
case "$ADMIN" in *@localhost*|*@127.0.0.1*) ;; *) echo "Refusing: the admin URL must be localhost"; exit 2;; esac
psql "$ADMIN" -qc "DROP DATABASE IF EXISTS th_acct" -c "CREATE DATABASE th_acct"
export DATABASE_URL="${ADMIN%/*}/th_acct" DIRECT_URL="${ADMIN%/*}/th_acct" DATABASE_SSL=false APP_TIMEZONE=Asia/Kolkata
export JWT_SECRET=accountability-check-secret-accountability
node src/migrations/run.js >/dev/null
node src/scripts/accountabilityCheck.js
