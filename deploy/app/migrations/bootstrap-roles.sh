#!/usr/bin/env bash
set -Eeuo pipefail

readonly migration_password_file="${TRAIL_SERVER_MIGRATION_PASSWORD_FILE:-}"
readonly api_password_file="${TRAIL_SERVER_API_PASSWORD_FILE:-}"

fail() {
  printf 'DATABASE_ROLE_BOOTSTRAP_FAIL: %s\n' "$*" >&2
  exit 1
}

[[ -r "${PGPASSFILE:-}" ]] || fail 'bootstrap credential file is missing'
[[ -r "${migration_password_file}" ]] || fail 'migration credential file is missing'
[[ -r "${api_password_file}" ]] || fail 'API credential file is missing'

migration_password="$(< "${migration_password_file}")"
api_password="$(< "${api_password_file}")"
[[ "${migration_password}" =~ ^[0-9a-f]{64}$ ]] \
  || fail 'migration credential does not have the generated-secret format'
[[ "${api_password}" =~ ^[0-9a-f]{64}$ ]] \
  || fail 'API credential does not have the generated-secret format'
[[ "${migration_password}" != "${api_password}" ]] \
  || fail 'migration and API credentials must be distinct'

for attempt in {1..30}; do
  pg_isready --quiet --host "${PGHOST}" --port "${PGPORT}" \
    --dbname "${PGDATABASE}" --username "${PGUSER}" && break
  [[ ${attempt} -lt 30 ]] || fail 'database did not become ready'
  sleep 1
done

# The generated credentials are fixed-format hex values. They are expanded only
# into this process's standard input and are never passed as command arguments,
# written to the repository, or emitted to logs.
psql --no-psqlrc --set ON_ERROR_STOP=1 >/dev/null <<SQL
DO \$memberships\$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_auth_members
    WHERE roleid IN (
      SELECT oid FROM pg_roles
      WHERE rolname IN ('trail_server_migration', 'trail_server_api')
    )
    OR member IN (
      SELECT oid FROM pg_roles
      WHERE rolname IN ('trail_server_migration', 'trail_server_api')
    )
  ) THEN
    RAISE EXCEPTION 'application database roles have unexpected membership edges';
  END IF;
END
\$memberships\$;

DO \$roles\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'trail_server_migration') THEN
    CREATE ROLE trail_server_migration LOGIN PASSWORD '${migration_password}';
  ELSE
    ALTER ROLE trail_server_migration PASSWORD '${migration_password}';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'trail_server_api') THEN
    CREATE ROLE trail_server_api LOGIN PASSWORD '${api_password}';
  ELSE
    ALTER ROLE trail_server_api PASSWORD '${api_password}';
  END IF;
END
\$roles\$;

ALTER ROLE trail_server_migration
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
ALTER ROLE trail_server_api
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

REVOKE ALL PRIVILEGES ON DATABASE trail_server FROM PUBLIC;
GRANT CONNECT ON DATABASE trail_server TO trail_server_migration;
GRANT CONNECT ON DATABASE trail_server TO trail_server_api;

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE SCHEMA IF NOT EXISTS trail_server AUTHORIZATION trail_server_migration;
ALTER SCHEMA trail_server OWNER TO trail_server_migration;
REVOKE ALL ON SCHEMA trail_server FROM PUBLIC;
GRANT USAGE ON SCHEMA trail_server TO trail_server_api;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO trail_server_migration;

ALTER TABLE IF EXISTS trail_server.schema_migrations OWNER TO trail_server_migration;
ALTER TABLE IF EXISTS trail_server.runtime_probe OWNER TO trail_server_migration;
ALTER TABLE IF EXISTS trail_server.operator_notes OWNER TO trail_server_migration;
SQL

unset migration_password api_password

printf 'TRAIL_SERVER_DATABASE_ROLE_BOOTSTRAP_RESULT=PASS\n'
