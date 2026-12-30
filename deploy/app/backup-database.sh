#!/usr/bin/env bash
set -Eeuo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly COMPOSE_FILE="${SCRIPT_DIR}/compose.yaml"
readonly BACKUP_DIR='/var/backups/trail-server'
readonly DATABASE_CONTAINER='trail-server-db'
readonly DATABASE_NAME='trail_server'
readonly DATABASE_SCHEMA='trail_server'
readonly ACCEPTED_VOLUME='trail-server-postgres-data'
readonly ACCEPTED_IMAGE='postgis/postgis:17-3.5@sha256:01a6a70e41e6c4467c8f55f6063555ed72db2d6662cd0d571040d42eadaeb6f6'

STAGING_DIR=''
FINAL_BUNDLE=''
API_STOPPED=''
BACKUP_VERIFIED=''

fail() {
  printf 'BACKUP_FAIL: %s\n' "$*" >&2
  exit 1
}

restore_api() {
  docker compose -f "${COMPOSE_FILE}" start trail-server-api >/dev/null || return 1
  for attempt in {1..30}; do
    curl --fail --silent --show-error http://127.0.0.1/api/health >/dev/null 2>&1 && return 0
    [[ ${attempt} -lt 30 ]] || return 1
    sleep 1
  done
}

cleanup() {
  local result=$?
  trap - EXIT
  if [[ -n "${STAGING_DIR}" && "${STAGING_DIR}" == "${BACKUP_DIR}"/.trail-server-schema[234]-*.partial.* && -d "${STAGING_DIR}" ]]; then
    rm -rf -- "${STAGING_DIR}"
  fi
  if [[ "${BACKUP_VERIFIED}" != 'true' && -n "${FINAL_BUNDLE}" \
    && "${FINAL_BUNDLE}" == "${BACKUP_DIR}"/trail-server-schema[234]-* && -d "${FINAL_BUNDLE}" ]]; then
    rm -rf -- "${FINAL_BUNDLE}"
  fi
  if [[ "${API_STOPPED}" == 'true' ]] && ! restore_api; then
    printf 'BACKUP_RECOVERY_FAIL: Trail Server API did not recover after backup failure\n' >&2
    [[ ${result} -ne 0 ]] || result=1
  fi
  exit "${result}"
}
trap cleanup EXIT

backup_client() {
  local entrypoint="$1"
  shift
  docker compose -f "${COMPOSE_FILE}" run --rm --no-deps --quiet-pull -T \
    --entrypoint "${entrypoint}" trail-server-backup "$@"
}

state_digest() {
  backup_client psql \
    --no-psqlrc --quiet --tuples-only --no-align --set ON_ERROR_STOP=1 \
    --username trail_server_migration --dbname "${DATABASE_NAME}" \
    --command "COPY (
      SELECT row_value FROM (
        SELECT 1 AS table_order, version::text AS row_order,
          jsonb_build_array('schema_migrations', version, migration_name, source_sha256, to_char(applied_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))::text AS row_value
        FROM trail_server.schema_migrations
        UNION ALL
        SELECT 2, id::text,
          jsonb_build_array('runtime_probe', id, to_char(initialized_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'), startup_count, to_char(last_started_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))::text
        FROM trail_server.runtime_probe
        UNION ALL
        SELECT 3, note_id::text,
          jsonb_build_array('operator_notes', note_id, idempotency_key, category, summary, details, to_char(recorded_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))::text
        FROM trail_server.operator_notes
      ) AS backup_rows
      ORDER BY table_order, row_order
    ) TO STDOUT" \
    | sha256sum | cut -d ' ' -f 1
}

managed_state_digest() {
  local version="$1"
  local lifecycle_rows=''
  if (( version >= 4 )); then
    lifecycle_rows="UNION ALL SELECT 8, kind || ':' || target_id::text, jsonb_build_array('record_deletions', to_jsonb(t) - 'deleted_at_utc', to_char(t.deleted_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))::text FROM trail_server.record_deletions t"
  fi
  backup_client psql \
    --no-psqlrc --quiet --tuples-only --no-align --set ON_ERROR_STOP=1 \
    --username trail_server_migration --dbname "${DATABASE_NAME}" \
    --command "COPY (
      SELECT row_value FROM (
        SELECT 1 AS table_order, account_id::text AS row_order, jsonb_build_array('named_accounts', to_jsonb(t))::text AS row_value FROM trail_server.named_accounts t
        UNION ALL SELECT 2, token_hash, jsonb_build_array('named_sessions', to_jsonb(t) - 'expires_at_utc', to_char(t.expires_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))::text FROM trail_server.named_sessions t
        UNION ALL SELECT 3, id::text, jsonb_build_array('managed_groups', to_jsonb(t) - 'recorded_at_utc', to_char(t.recorded_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))::text FROM trail_server.managed_groups t
        UNION ALL SELECT 4, id::text, jsonb_build_array('managed_devices', to_jsonb(t) - 'recorded_at_utc', to_char(t.recorded_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))::text FROM trail_server.managed_devices t
        UNION ALL SELECT 5, group_id::text || ':' || device_id::text, jsonb_build_array('device_memberships', to_jsonb(t) - 'recorded_at_utc', to_char(t.recorded_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))::text FROM trail_server.device_memberships t
        UNION ALL SELECT 6, actor_id::text || ':' || request_id::text, jsonb_build_array('record_requests', to_jsonb(t))::text FROM trail_server.record_requests t
        UNION ALL SELECT 7, audit_id::text, jsonb_build_array('record_audit', to_jsonb(t) - 'recorded_at_utc', to_char(t.recorded_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))::text FROM trail_server.record_audit t
        ${lifecycle_rows}
      ) AS managed_rows ORDER BY table_order, row_order
    ) TO STDOUT" \
    | sha256sum | cut -d ' ' -f 1
}

[[ ${EUID} -eq 0 ]] || fail 'run this backup as root'
[[ -z "${DOCKER_HOST:-}" ]] || fail 'remote Docker daemons are not allowed'
umask 077
exec 9>/run/lock/trail-server-backup.lock
flock --nonblock 9 || fail 'another Trail Server backup is already running'

docker compose -f "${COMPOSE_FILE}" ps --status running --services \
  | grep -qx "${DATABASE_CONTAINER}" || fail 'Trail Server database container is not running'
docker compose -f "${COMPOSE_FILE}" ps --status running --services \
  | grep -qx 'trail-server-api' || fail 'Trail Server API container is not running'

volume_name="$(docker inspect "${DATABASE_CONTAINER}" --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}')"
[[ "${volume_name}" == "${ACCEPTED_VOLUME}" ]] || fail 'database is not using the accepted named volume'
image_name="$(docker inspect "${DATABASE_CONTAINER}" --format '{{.Config.Image}}')"
[[ "${image_name}" == "${ACCEPTED_IMAGE}" ]] || fail 'database is not using the accepted digest-pinned image'

schema_version="$(docker exec "${DATABASE_CONTAINER}" psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --username trail_server --dbname "${DATABASE_NAME}" --command 'SELECT max(version) FROM trail_server.schema_migrations')"
[[ "${schema_version}" =~ ^[234]$ ]] || fail 'database schema version 2, 3 or 4 is required'
expected_migrations='1:V001__foundation.sql:fbc62fdb231b40e157cfb44f59fc37bab790786d169c365d2901ebdc0f8f02e9,2:V002__operator_notes.sql:edcd7755f85a96f950c34d7af2ddd31f72245d90d59b4f85823e7c72b8acd70d'
if (( schema_version >= 3 )); then
  expected_migrations+=',3:V003__managed_records.sql:2c0ba7206188e5bc67f9f0b421c0957463c7739759dc45c0badf4a0086e6735a'
fi
if (( schema_version >= 4 )); then
  expected_migrations+=',4:V004__record_lifecycle.sql:9e4d352eac1b6c796ad6eb7fc94886ea85d45a1dd6ef0e1d428656809c99414e'
fi
actual_migrations="$(docker exec "${DATABASE_CONTAINER}" psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --username trail_server --dbname "${DATABASE_NAME}" --command "SELECT string_agg(version::text || ':' || migration_name || ':' || source_sha256, ',' ORDER BY version) FROM trail_server.schema_migrations")"
[[ "${actual_migrations}" == "${expected_migrations}" ]] || fail 'database migration ledger does not match accepted source'

# The API is the only application writer. Quiescing it keeps the manifest and
# both dump views at one stable state without interrupting PostgreSQL itself.
# A failed stop may already have stopped the API; retain recovery ownership.
API_STOPPED='true'
docker compose -f "${COMPOSE_FILE}" stop trail-server-api >/dev/null

operator_note_count="$(backup_client psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --username trail_server_migration --dbname "${DATABASE_NAME}" --command 'SELECT count(*) FROM trail_server.operator_notes')"
[[ "${operator_note_count}" =~ ^[0-9]+$ ]] || fail 'operator-note count is invalid'
source_state_sha256="$(state_digest)"
[[ "${source_state_sha256}" =~ ^[0-9a-f]{64}$ ]] || fail 'source-state digest is invalid'
managed_state_sha256=''
if (( schema_version >= 3 )); then
  managed_state_sha256="$(managed_state_digest "${schema_version}")"
  [[ "${managed_state_sha256}" =~ ^[0-9a-f]{64}$ ]] || fail 'managed-state digest is invalid'
fi

install -d -m 0700 -o root -g root "${BACKUP_DIR}"
timestamp="$(date --utc +'%Y%m%dT%H%M%SZ')"
backup_id="trail-server-schema${schema_version}-${timestamp}-$(openssl rand -hex 4)"
bundle_path="${BACKUP_DIR}/${backup_id}"
[[ ! -e "${bundle_path}" ]] || fail 'refusing to overwrite an existing backup bundle'
STAGING_DIR="$(mktemp -d --tmpdir="${BACKUP_DIR}" ".${backup_id}.partial.XXXXXX")"
dump_path="${STAGING_DIR}/database.dump"
manifest_path="${STAGING_DIR}/manifest.txt"

backup_client pg_dump --format=custom --compress=9 --no-owner --no-privileges \
  --schema="${DATABASE_SCHEMA}" --username=trail_server_migration --dbname="${DATABASE_NAME}" \
  > "${dump_path}"
[[ -s "${dump_path}" ]] || fail 'database dump is empty'
backup_client pg_restore --list < "${dump_path}" > /dev/null || fail 'database dump catalog is unreadable'

dump_sha256="$(sha256sum "${dump_path}" | cut -d ' ' -f 1)"
schema_sha256="$(backup_client pg_dump --schema-only --no-owner --no-privileges \
  --schema="${DATABASE_SCHEMA}" --username=trail_server_migration --dbname="${DATABASE_NAME}" \
  | sed -e '/^\\restrict /d' -e '/^\\unrestrict /d' | sha256sum | cut -d ' ' -f 1)"
printf '%s\n' \
  'format=trail-server-logical-backup-v1' \
  'scope=trail_server_schema' \
  "schema_version=${schema_version}" \
  "migration_count=${schema_version}" \
  "operator_note_count=${operator_note_count}" \
  "source_state_sha256=${source_state_sha256}" \
  "schema_sha256=${schema_sha256}" \
  "dump_sha256=${dump_sha256}" \
  "created_at_utc=${timestamp}" \
  'database_image_sha256=01a6a70e41e6c4467c8f55f6063555ed72db2d6662cd0d571040d42eadaeb6f6' \
  > "${manifest_path}"
if (( schema_version >= 3 )); then
  printf 'managed_state_sha256=%s\n' "${managed_state_sha256}" >> "${manifest_path}"
fi
chmod 0600 "${dump_path}" "${manifest_path}"
mv --no-clobber -- "${STAGING_DIR}" "${bundle_path}"
STAGING_DIR=''
FINAL_BUNDLE="${bundle_path}"

restore_api || fail 'Trail Server API did not recover after backup capture'
API_STOPPED=''
if (( schema_version == 2 )); then
  "${SCRIPT_DIR}/verify-app.sh" >/dev/null
else
  curl --fail --silent --show-error http://127.0.0.1/api/health \
    | grep -Eq '"schemaVersion"[[:space:]]*:[[:space:]]*'"${schema_version}" \
    || fail 'Trail Server API did not report the backed-up schema after restart'
fi
BACKUP_VERIFIED='true'

printf 'TRAIL_SERVER_BACKUP_RESULT=PASS schema=%s operator_notes=%s dump_sha256=%s\n' \
  "${schema_version}" "${operator_note_count}" "${dump_sha256}"
printf 'BACKUP_PATH=%s/database.dump\nMANIFEST_PATH=%s/manifest.txt\n' "${bundle_path}" "${bundle_path}"
