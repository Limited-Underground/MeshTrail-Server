#!/usr/bin/env bash
set -Eeuo pipefail

readonly migration_v001='/migrations/V001__foundation.sql'
readonly rendered_v001='/tmp/V001__foundation.sql'
readonly expected_v001_name='V001__foundation.sql'
readonly expected_v001_sha256='fbc62fdb231b40e157cfb44f59fc37bab790786d169c365d2901ebdc0f8f02e9'
readonly migration_v002='/migrations/V002__operator_notes.sql'
readonly rendered_v002='/tmp/V002__operator_notes.sql'
readonly expected_v002_name='V002__operator_notes.sql'
readonly expected_v002_sha256='edcd7755f85a96f950c34d7af2ddd31f72245d90d59b4f85823e7c72b8acd70d'

fail() {
  printf 'MIGRATION_FAIL: %s\n' "$*" >&2
  exit 1
}

[[ -r "${migration_v001}" ]] || fail 'foundation migration is missing'
[[ -r "${migration_v002}" ]] || fail 'operator-notes migration is missing'
[[ -r "${PGPASSFILE}" ]] || fail 'database credential file is missing'
v001_checksum="$(sha256sum "${migration_v001}" | cut -d ' ' -f 1)"
v002_checksum="$(sha256sum "${migration_v002}" | cut -d ' ' -f 1)"
[[ "${v001_checksum}" == "${expected_v001_sha256}" ]] \
  || fail 'foundation migration source does not match the accepted checksum'
[[ "${v002_checksum}" == "${expected_v002_sha256}" ]] \
  || fail 'operator-notes migration source does not match the accepted checksum'

for attempt in {1..30}; do
  pg_isready --quiet --host "${PGHOST}" --port "${PGPORT}" \
    --dbname "${PGDATABASE}" --username "${PGUSER}" && break
  [[ ${attempt} -lt 30 ]] || fail 'database did not become ready'
  sleep 1
done

psql --no-psqlrc --set ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE IF NOT EXISTS trail_server.schema_migrations (
    version integer PRIMARY KEY,
    migration_name text NOT NULL UNIQUE,
    source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    applied_at_utc timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
SQL

prerequisites="$(psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 \
  --command "SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis'), (SELECT nspowner = (SELECT oid FROM pg_roles WHERE rolname = CURRENT_USER) FROM pg_namespace WHERE nspname = 'trail_server')")"
[[ "${prerequisites}" == 't|t' ]] \
  || fail 'privileged extension and owned application schema prerequisites are missing'

stored_v001_checksum="$(psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 \
  --command "SELECT source_sha256 FROM trail_server.schema_migrations WHERE version = 1")"

if [[ -n "${stored_v001_checksum}" && "${stored_v001_checksum}" != "${v001_checksum}" ]]; then
  fail 'applied migration checksum does not match public source'
fi

if [[ -z "${stored_v001_checksum}" ]]; then
  # Bootstrap owns the privileged extension/schema creation boundary. Omit
  # exactly those already-verified idempotent declarations while preserving the
  # immutable public V001 source and its recorded checksum.
  sed \
    -e '/^CREATE EXTENSION IF NOT EXISTS postgis;$/d' \
    -e '/^CREATE SCHEMA IF NOT EXISTS trail_server;$/d' \
    -e "s/__MIGRATION_CHECKSUM__/${v001_checksum}/" \
    "${migration_v001}" > "${rendered_v001}"
  psql --no-psqlrc --set ON_ERROR_STOP=1 --single-transaction --file "${rendered_v001}"
fi

applied_v001="$(psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 \
  --command "SELECT migration_name || ':' || source_sha256 FROM trail_server.schema_migrations WHERE version = 1")"
[[ "${applied_v001}" == "${expected_v001_name}:${v001_checksum}" ]] \
  || fail 'foundation migration ledger verification failed'

stored_v002_checksum="$(psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 \
  --command "SELECT source_sha256 FROM trail_server.schema_migrations WHERE version = 2")"
if [[ -n "${stored_v002_checksum}" && "${stored_v002_checksum}" != "${v002_checksum}" ]]; then
  fail 'applied operator-notes migration checksum does not match public source'
fi

if [[ -z "${stored_v002_checksum}" ]]; then
  sed "s/__MIGRATION_CHECKSUM__/${v002_checksum}/" \
    "${migration_v002}" > "${rendered_v002}"
  psql --no-psqlrc --set ON_ERROR_STOP=1 --single-transaction --file "${rendered_v002}"
fi

applied_v002="$(psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 \
  --command "SELECT migration_name || ':' || source_sha256 FROM trail_server.schema_migrations WHERE version = 2")"
[[ "${applied_v002}" == "${expected_v002_name}:${v002_checksum}" ]] \
  || fail 'operator-notes migration ledger verification failed'

# Existing schema2 deployments stay unchanged. A schema3 deployment must opt in
# on every invocation; fail before grant changes if configuration was lost.
managed_version="$(psql --no-psqlrc -At --set ON_ERROR_STOP=1 -c 'SELECT version FROM trail_server.schema_migrations WHERE version IN (3,4) ORDER BY version')"
if [[ -n "$managed_version" && "${TRAIL_SERVER_MANAGED_RECORDS_MIGRATION:-false}" != 'true' ]]; then
  fail 'schema3/schema4 requires explicit managed-record migration configuration'
fi

if [[ "${TRAIL_SERVER_MANAGED_RECORDS_MIGRATION:-false}" == 'true' ]]; then
  # Validate lifecycle source/ledger before schema3 can revoke its grants.
  bash /migrations/run-record-lifecycle-migration.sh --validate-only
  bash /migrations/run-managed-record-migration.sh
  bash /migrations/run-record-lifecycle-migration.sh
fi

# Runtime permissions are reconciled outside V001 so the checksum of the
# already deployed migration remains immutable during the role-separation
# upgrade. Future migrations must grant only the permissions their API paths
# actually require.
psql --no-psqlrc --set ON_ERROR_STOP=1 >/dev/null <<'SQL'
BEGIN;
REVOKE ALL ON trail_server.schema_migrations,trail_server.runtime_probe,trail_server.operator_notes FROM trail_server_api;
GRANT SELECT ON trail_server.schema_migrations TO trail_server_api;
GRANT SELECT ON trail_server.runtime_probe TO trail_server_api;
GRANT UPDATE (startup_count, last_started_at_utc)
  ON trail_server.runtime_probe TO trail_server_api;
GRANT SELECT ON trail_server.operator_notes TO trail_server_api;
GRANT INSERT (note_id, idempotency_key, category, summary, details)
  ON trail_server.operator_notes TO trail_server_api;
COMMIT;
SQL

if [[ "${TRAIL_SERVER_MANAGED_RECORDS_MIGRATION:-false}" == 'true' ]]; then
  printf 'TRAIL_SERVER_MIGRATION_RESULT=PASS version=4\n'
else
  printf 'TRAIL_SERVER_MIGRATION_RESULT=PASS version=2\n'
fi