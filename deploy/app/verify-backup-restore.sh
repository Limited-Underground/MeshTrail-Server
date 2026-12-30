#!/usr/bin/env bash
set -Eeuo pipefail

readonly DATABASE_IMAGE='postgis/postgis:17-3.5@sha256:01a6a70e41e6c4467c8f55f6063555ed72db2d6662cd0d571040d42eadaeb6f6'
readonly LIVE_CONTAINER='trail-server-db'
readonly LIVE_VOLUME='trail-server-postgres-data'
readonly EXPECTED_V001_SHA256='fbc62fdb231b40e157cfb44f59fc37bab790786d169c365d2901ebdc0f8f02e9'
readonly EXPECTED_V002_SHA256='edcd7755f85a96f950c34d7af2ddd31f72245d90d59b4f85823e7c72b8acd70d'
readonly EXPECTED_V003_SHA256='2c0ba7206188e5bc67f9f0b421c0957463c7739759dc45c0badf4a0086e6735a'
readonly EXPECTED_V004_SHA256='9e4d352eac1b6c796ad6eb7fc94886ea85d45a1dd6ef0e1d428656809c99414e'

RESTORE_CONTAINER=''
RESTORE_VOLUME=''
RESTORE_SECRET_DIR=''
PROOF_TOKEN=''

fail() {
  printf 'RESTORE_FAIL: %s\n' "$*" >&2
  exit 1
}

cleanup() {
  if [[ -n "${RESTORE_CONTAINER}" && "${RESTORE_CONTAINER}" == trail-server-restore-* ]]; then
    container_token="$(docker inspect "${RESTORE_CONTAINER}" --format '{{index .Config.Labels "org.limitedunderground.trail-server.restore-proof"}}' 2>/dev/null || true)"
    [[ "${container_token}" != "${PROOF_TOKEN}" ]] || docker rm --force "${RESTORE_CONTAINER}" >/dev/null 2>&1 || true
  fi
  if [[ -n "${RESTORE_VOLUME}" && "${RESTORE_VOLUME}" == trail-server-restore-* ]]; then
    volume_token="$(docker volume inspect "${RESTORE_VOLUME}" --format '{{index .Labels "org.limitedunderground.trail-server.restore-proof"}}' 2>/dev/null || true)"
    [[ "${volume_token}" != "${PROOF_TOKEN}" ]] || docker volume rm "${RESTORE_VOLUME}" >/dev/null 2>&1 || true
  fi
  if [[ -n "${RESTORE_SECRET_DIR}" && "${RESTORE_SECRET_DIR}" == /tmp/trail-server-restore-secret.* && -d "${RESTORE_SECRET_DIR}" ]]; then
    rm -rf -- "${RESTORE_SECRET_DIR}"
  fi
}
trap cleanup EXIT

cleanup_restore_strict() {
  [[ "${RESTORE_CONTAINER}" == trail-server-restore-* ]] || fail 'refusing unsafe restore-container cleanup'
  [[ "$(docker inspect "${RESTORE_CONTAINER}" --format '{{index .Config.Labels "org.limitedunderground.trail-server.restore-proof"}}')" == "${PROOF_TOKEN}" ]] \
    || fail 'restore-container cleanup label does not match'
  docker rm --force "${RESTORE_CONTAINER}" >/dev/null || fail 'could not remove disposable restore container'
  RESTORE_CONTAINER=''

  [[ "${RESTORE_VOLUME}" == trail-server-restore-* ]] || fail 'refusing unsafe restore-volume cleanup'
  [[ "$(docker volume inspect "${RESTORE_VOLUME}" --format '{{index .Labels "org.limitedunderground.trail-server.restore-proof"}}')" == "${PROOF_TOKEN}" ]] \
    || fail 'restore-volume cleanup label does not match'
  docker volume rm "${RESTORE_VOLUME}" >/dev/null || fail 'could not remove disposable restore volume'
  RESTORE_VOLUME=''

  [[ "${RESTORE_SECRET_DIR}" == /tmp/trail-server-restore-secret.* && -d "${RESTORE_SECRET_DIR}" ]] \
    || fail 'refusing unsafe restore-secret cleanup'
  rm -rf -- "${RESTORE_SECRET_DIR}"
  RESTORE_SECRET_DIR=''
}

manifest_value() {
  local key="$1"
  local value
  value="$(sed -n "s/^${key}=//p" "${MANIFEST_PATH}")"
  [[ "$(grep -c "^${key}=" "${MANIFEST_PATH}")" == '1' ]] || fail "manifest field ${key} must occur exactly once"
  printf '%s' "${value}"
}

state_digest() {
  docker exec "${RESTORE_CONTAINER}" psql \
    --no-psqlrc --quiet --tuples-only --no-align --set ON_ERROR_STOP=1 \
    --username trail_restore_admin --dbname trail_restore \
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
  docker exec "${RESTORE_CONTAINER}" psql \
    --no-psqlrc --quiet --tuples-only --no-align --set ON_ERROR_STOP=1 \
    --username trail_restore_admin --dbname trail_restore \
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

[[ ${EUID} -eq 0 ]] || fail 'run this verifier as root'
[[ -z "${DOCKER_HOST:-}" ]] || fail 'remote Docker daemons are not allowed'
[[ $# -eq 1 ]] || fail 'usage: verify-backup-restore.sh /var/backups/trail-server/<bundle>/database.dump'
DUMP_PATH="$(realpath --canonicalize-existing -- "$1")"
BUNDLE_DIR="$(dirname -- "${DUMP_PATH}")"
MANIFEST_PATH="${BUNDLE_DIR}/manifest.txt"
[[ "${DUMP_PATH}" == /var/backups/trail-server/trail-server-schema[234]-*/database.dump \
  && "$(dirname -- "${BUNDLE_DIR}")" == '/var/backups/trail-server' ]] \
  || fail 'backup must be an existing canonical bundle under /var/backups/trail-server'
[[ "$(stat -c '%U:%G:%a' "${BUNDLE_DIR}")" == 'root:root:700' ]] || fail 'backup bundle permissions must be root:root 0700'
[[ -f "${DUMP_PATH}" && ! -L "${DUMP_PATH}" ]] || fail 'backup dump must be a regular non-symlink file'
[[ -f "${MANIFEST_PATH}" && ! -L "${MANIFEST_PATH}" ]] || fail 'backup manifest is missing or unsafe'
[[ "$(stat -c '%U:%G:%a' "${DUMP_PATH}")" == 'root:root:600' ]] || fail 'backup dump permissions must be root:root 0600'
[[ "$(stat -c '%U:%G:%a' "${MANIFEST_PATH}")" == 'root:root:600' ]] || fail 'backup manifest permissions must be root:root 0600'

schema_version="$(manifest_value schema_version)"
[[ "${schema_version}" =~ ^[234]$ ]] || fail 'backup schema version 2, 3 or 4 is required'
[[ "${BUNDLE_DIR##*/}" == trail-server-schema${schema_version}-* ]] || fail 'bundle name and manifest schema version differ'
expected_manifest_keys="$(printf '%s\n' created_at_utc database_image_sha256 dump_sha256 format migration_count operator_note_count schema_sha256 schema_version scope source_state_sha256)"
expected_manifest_lines=10
if (( schema_version >= 3 )); then
  expected_manifest_keys="$(printf '%s\n' created_at_utc database_image_sha256 dump_sha256 format managed_state_sha256 migration_count operator_note_count schema_sha256 schema_version scope source_state_sha256)"
  expected_manifest_lines=11
fi
actual_manifest_keys="$(cut -d '=' -f 1 "${MANIFEST_PATH}" | LC_ALL=C sort)"
[[ "$(grep -c '^' "${MANIFEST_PATH}")" == "${expected_manifest_lines}" && "${actual_manifest_keys}" == "${expected_manifest_keys}" ]] \
  || fail 'backup manifest keys are not exact'
grep -Eqv '^[a-z][a-z0-9_]*=[^[:cntrl:]]*$' "${MANIFEST_PATH}" && fail 'backup manifest contains an invalid line'

[[ "$(manifest_value format)" == 'trail-server-logical-backup-v1' ]] || fail 'unsupported backup format'
[[ "$(manifest_value scope)" == 'trail_server_schema' ]] || fail 'unsupported backup scope'
[[ "$(manifest_value migration_count)" == "${schema_version}" ]] || fail 'backup migration count does not match schema version'
created_at_utc="$(manifest_value created_at_utc)"
[[ "${created_at_utc}" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || fail 'backup creation timestamp is invalid'
[[ "$(manifest_value database_image_sha256)" == '01a6a70e41e6c4467c8f55f6063555ed72db2d6662cd0d571040d42eadaeb6f6' ]] \
  || fail 'backup database image digest is not accepted'
expected_note_count="$(manifest_value operator_note_count)"
expected_state_sha256="$(manifest_value source_state_sha256)"
expected_schema_sha256="$(manifest_value schema_sha256)"
expected_dump_sha256="$(manifest_value dump_sha256)"
[[ "${expected_note_count}" =~ ^[0-9]+$ ]] || fail 'manifest operator-note count is invalid'
[[ "${expected_state_sha256}" =~ ^[0-9a-f]{64}$ ]] || fail 'manifest state digest is invalid'
[[ "${expected_schema_sha256}" =~ ^[0-9a-f]{64}$ ]] || fail 'manifest schema digest is invalid'
[[ "${expected_dump_sha256}" =~ ^[0-9a-f]{64}$ ]] || fail 'manifest dump digest is invalid'
expected_managed_state_sha256=''
if (( schema_version >= 3 )); then
  expected_managed_state_sha256="$(manifest_value managed_state_sha256)"
  [[ "${expected_managed_state_sha256}" =~ ^[0-9a-f]{64}$ ]] || fail 'manifest managed-state digest is invalid'
fi
[[ "$(sha256sum "${DUMP_PATH}" | cut -d ' ' -f 1)" == "${expected_dump_sha256}" ]] || fail 'backup dump digest does not match its manifest'

live_volume_before="$(docker inspect "${LIVE_CONTAINER}" --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' 2>/dev/null || true)"
[[ "${live_volume_before}" == "${LIVE_VOLUME}" ]] || fail 'live database is not using the accepted named volume'
live_volume_identity_before="$(docker volume inspect "${LIVE_VOLUME}" --format '{{.Name}}|{{.Mountpoint}}|{{.CreatedAt}}')"

PROOF_TOKEN="$(openssl rand -hex 6)"
RESTORE_CONTAINER="trail-server-restore-${PROOF_TOKEN}"
RESTORE_VOLUME="trail-server-restore-${PROOF_TOKEN}"
RESTORE_SECRET_DIR="$(mktemp -d /tmp/trail-server-restore-secret.XXXXXX)"
chmod 0700 "${RESTORE_SECRET_DIR}"
openssl rand -hex 32 > "${RESTORE_SECRET_DIR}/database-password"
chmod 0600 "${RESTORE_SECRET_DIR}/database-password"
docker volume create --label "org.limitedunderground.trail-server.restore-proof=${PROOF_TOKEN}" "${RESTORE_VOLUME}" >/dev/null
docker run --detach --name "${RESTORE_CONTAINER}" \
  --label "org.limitedunderground.trail-server.restore-proof=${PROOF_TOKEN}" \
  --network none \
  --mount "source=${RESTORE_VOLUME},destination=/var/lib/postgresql/data" \
  --mount "type=bind,source=${RESTORE_SECRET_DIR}/database-password,destination=/run/secrets/restore-password,readonly" \
  --env POSTGRES_DB=trail_restore \
  --env POSTGRES_USER=trail_restore_admin \
  --env POSTGRES_PASSWORD_FILE=/run/secrets/restore-password \
  --security-opt no-new-privileges:true \
  "${DATABASE_IMAGE}" >/dev/null

for attempt in {1..30}; do
  docker exec "${RESTORE_CONTAINER}" pg_isready --quiet --username trail_restore_admin --dbname trail_restore && break
  [[ ${attempt} -lt 30 ]] || fail 'disposable restore database did not become ready'
  sleep 1
done

docker exec --interactive "${RESTORE_CONTAINER}" psql \
  --no-psqlrc --set ON_ERROR_STOP=1 \
  --username trail_restore_admin --dbname trail_restore >/dev/null <<'SQL'
CREATE ROLE trail_server_migration NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE trail_server_api NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
REVOKE ALL PRIVILEGES ON DATABASE trail_restore FROM PUBLIC;
GRANT CONNECT ON DATABASE trail_restore TO trail_server_migration, trail_server_api;
GRANT CREATE ON DATABASE trail_restore TO trail_server_migration;
SQL

docker exec --interactive "${RESTORE_CONTAINER}" pg_restore \
  --exit-on-error --single-transaction --no-owner --no-privileges \
  --role trail_server_migration \
  --username trail_restore_admin --dbname trail_restore \
  < "${DUMP_PATH}" >/dev/null

docker exec --interactive "${RESTORE_CONTAINER}" psql \
  --no-psqlrc --set ON_ERROR_STOP=1 \
  --username trail_restore_admin --dbname trail_restore >/dev/null <<'SQL'
REVOKE ALL ON SCHEMA trail_server FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA trail_server FROM PUBLIC;
REVOKE CREATE, TEMP ON DATABASE trail_restore FROM trail_server_migration;
GRANT USAGE ON SCHEMA trail_server TO trail_server_api;
GRANT SELECT ON trail_server.schema_migrations TO trail_server_api;
GRANT SELECT ON trail_server.runtime_probe TO trail_server_api;
GRANT UPDATE (startup_count, last_started_at_utc) ON trail_server.runtime_probe TO trail_server_api;
GRANT SELECT ON trail_server.operator_notes TO trail_server_api;
GRANT INSERT (note_id, idempotency_key, category, summary, details) ON trail_server.operator_notes TO trail_server_api;
SQL

if (( schema_version >= 3 )); then
  docker exec --interactive "${RESTORE_CONTAINER}" psql \
    --no-psqlrc --set ON_ERROR_STOP=1 \
    --username trail_restore_admin --dbname trail_restore >/dev/null <<'SQL'
REVOKE ALL ON trail_server.named_accounts,trail_server.named_sessions,trail_server.managed_groups,trail_server.managed_devices,trail_server.device_memberships,trail_server.record_requests,trail_server.record_audit FROM PUBLIC,trail_server_api;
REVOKE ALL ON FUNCTION trail_server.lock_record_actor(uuid) FROM PUBLIC,trail_server_api;
GRANT SELECT ON trail_server.named_accounts TO trail_server_api;
GRANT SELECT,INSERT,DELETE ON trail_server.named_sessions TO trail_server_api;
GRANT SELECT ON trail_server.managed_groups,trail_server.managed_devices,trail_server.device_memberships,trail_server.record_requests,trail_server.record_audit TO trail_server_api;
GRANT INSERT(id,name) ON trail_server.managed_groups,trail_server.managed_devices TO trail_server_api;
GRANT INSERT(group_id,device_id,actor_id) ON trail_server.device_memberships TO trail_server_api;
GRANT INSERT(actor_id,request_id,payload_hash,result_id) ON trail_server.record_requests TO trail_server_api;
GRANT INSERT(audit_id,actor_id,action,target_id,group_id,authority_confirmed) ON trail_server.record_audit TO trail_server_api;
GRANT EXECUTE ON FUNCTION trail_server.lock_record_actor(uuid) TO trail_server_api;
SQL
fi
if (( schema_version >= 4 )); then
  docker exec --interactive "${RESTORE_CONTAINER}" psql \
    --no-psqlrc --set ON_ERROR_STOP=1 \
    --username trail_restore_admin --dbname trail_restore >/dev/null <<'SQL'
REVOKE ALL ON trail_server.record_deletions FROM PUBLIC,trail_server_api;
REVOKE ALL ON FUNCTION trail_server.lock_record_target(text,uuid) FROM PUBLIC,trail_server_api;
GRANT SELECT,INSERT ON trail_server.record_deletions TO trail_server_api;
GRANT DELETE ON trail_server.managed_groups,trail_server.managed_devices,trail_server.device_memberships,trail_server.record_audit TO trail_server_api;
GRANT UPDATE(retired,payload_hash) ON trail_server.record_requests TO trail_server_api;
GRANT INSERT(resource_kind,resource_group,retired) ON trail_server.record_requests TO trail_server_api;
GRANT EXECUTE ON FUNCTION trail_server.lock_record_target(text,uuid) TO trail_server_api;
SQL
fi

restored_schema_version="$(docker exec "${RESTORE_CONTAINER}" psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --username trail_restore_admin --dbname trail_restore --command 'SELECT max(version) FROM trail_server.schema_migrations')"
[[ "${restored_schema_version}" == "${schema_version}" ]] || fail 'restored schema version does not match the manifest'
restored_migrations="$(docker exec "${RESTORE_CONTAINER}" psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --username trail_restore_admin --dbname trail_restore --command "SELECT string_agg(version::text || ':' || migration_name || ':' || source_sha256, ',' ORDER BY version) FROM trail_server.schema_migrations")"
expected_migrations="1:V001__foundation.sql:${EXPECTED_V001_SHA256},2:V002__operator_notes.sql:${EXPECTED_V002_SHA256}"
if (( schema_version >= 3 )); then expected_migrations+=",3:V003__managed_records.sql:${EXPECTED_V003_SHA256}"; fi
if (( schema_version >= 4 )); then expected_migrations+=",4:V004__record_lifecycle.sql:${EXPECTED_V004_SHA256}"; fi
[[ "${restored_migrations}" == "${expected_migrations}" ]] || fail 'restored migration ledger does not match accepted source'
restored_owners="$(docker exec "${RESTORE_CONTAINER}" psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --username trail_restore_admin --dbname trail_restore --command "SELECT string_agg(c.relname || ':' || r.rolname, ',' ORDER BY c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner WHERE n.nspname='trail_server' AND c.relkind='r'")"
expected_owners='operator_notes:trail_server_migration,runtime_probe:trail_server_migration,schema_migrations:trail_server_migration'
if (( schema_version >= 3 )); then
  expected_owners='device_memberships:trail_server_migration,managed_devices:trail_server_migration,managed_groups:trail_server_migration,named_accounts:trail_server_migration,named_sessions:trail_server_migration,operator_notes:trail_server_migration,record_audit:trail_server_migration,record_requests:trail_server_migration,runtime_probe:trail_server_migration,schema_migrations:trail_server_migration'
fi
if (( schema_version >= 4 )); then
  expected_owners='device_memberships:trail_server_migration,managed_devices:trail_server_migration,managed_groups:trail_server_migration,named_accounts:trail_server_migration,named_sessions:trail_server_migration,operator_notes:trail_server_migration,record_audit:trail_server_migration,record_deletions:trail_server_migration,record_requests:trail_server_migration,runtime_probe:trail_server_migration,schema_migrations:trail_server_migration'
fi
[[ "${restored_owners}" == "${expected_owners}" ]] || fail 'restored table ownership is not assigned to the migration role'
public_grants="$(docker exec "${RESTORE_CONTAINER}" psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --username trail_restore_admin --dbname trail_restore --command "SELECT count(*) FROM information_schema.role_table_grants WHERE table_schema='trail_server' AND grantee='PUBLIC'")"
[[ "${public_grants}" == '0' ]] || fail 'restored tables grant privileges to PUBLIC'
restored_privileges="$(docker exec "${RESTORE_CONTAINER}" psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --username trail_restore_admin --dbname trail_restore --command "SELECT has_database_privilege('trail_server_migration', 'trail_restore', 'CONNECT'), has_database_privilege('trail_server_migration', 'trail_restore', 'CREATE'), has_database_privilege('trail_server_migration', 'trail_restore', 'TEMP'), has_database_privilege('trail_server_api', 'trail_restore', 'CONNECT'), has_database_privilege('trail_server_api', 'trail_restore', 'CREATE'), has_database_privilege('trail_server_api', 'trail_restore', 'TEMP'), has_schema_privilege('trail_server_api', 'trail_server', 'USAGE'), has_schema_privilege('trail_server_api', 'trail_server', 'CREATE'), has_table_privilege('trail_server_api', 'trail_server.schema_migrations', 'SELECT'), has_table_privilege('trail_server_api', 'trail_server.runtime_probe', 'SELECT'), has_table_privilege('trail_server_api', 'trail_server.runtime_probe', 'UPDATE'), has_column_privilege('trail_server_api', 'trail_server.runtime_probe', 'startup_count', 'UPDATE'), has_column_privilege('trail_server_api', 'trail_server.runtime_probe', 'initialized_at_utc', 'UPDATE'), has_table_privilege('trail_server_api', 'trail_server.operator_notes', 'SELECT'), has_table_privilege('trail_server_api', 'trail_server.operator_notes', 'INSERT'), has_table_privilege('trail_server_api', 'trail_server.operator_notes', 'UPDATE'), has_table_privilege('trail_server_api', 'trail_server.operator_notes', 'DELETE'), has_column_privilege('trail_server_api', 'trail_server.operator_notes', 'note_id', 'INSERT'), has_column_privilege('trail_server_api', 'trail_server.operator_notes', 'recorded_at_utc', 'INSERT')")"
[[ "${restored_privileges}" == 't|f|f|t|f|f|t|f|t|t|f|t|f|t|f|f|f|t|f' ]] || fail 'restored runtime grants are not least privilege'
if (( schema_version >= 3 )); then
  managed_privileges="$(docker exec "${RESTORE_CONTAINER}" psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --username trail_restore_admin --dbname trail_restore --command "SELECT
    has_table_privilege('trail_server_api','trail_server.named_accounts','SELECT')
    AND NOT has_table_privilege('trail_server_api','trail_server.named_accounts','INSERT,UPDATE,DELETE')
    AND has_table_privilege('trail_server_api','trail_server.named_sessions','SELECT')
    AND has_table_privilege('trail_server_api','trail_server.named_sessions','INSERT')
    AND has_table_privilege('trail_server_api','trail_server.named_sessions','DELETE')
    AND NOT has_table_privilege('trail_server_api','trail_server.named_sessions','UPDATE')
    AND has_table_privilege('trail_server_api','trail_server.managed_groups','SELECT')
    AND has_table_privilege('trail_server_api','trail_server.managed_devices','SELECT')
    AND has_table_privilege('trail_server_api','trail_server.device_memberships','SELECT')
    AND has_table_privilege('trail_server_api','trail_server.record_requests','SELECT')
    AND has_table_privilege('trail_server_api','trail_server.record_audit','SELECT')
    AND NOT has_table_privilege('trail_server_api','trail_server.managed_groups','INSERT,UPDATE')
    AND NOT has_table_privilege('trail_server_api','trail_server.managed_devices','INSERT,UPDATE')
    AND NOT has_table_privilege('trail_server_api','trail_server.device_memberships','INSERT,UPDATE')
    AND NOT has_table_privilege('trail_server_api','trail_server.record_requests','INSERT,UPDATE,DELETE')
    AND NOT has_table_privilege('trail_server_api','trail_server.record_audit','INSERT,UPDATE')
    AND has_column_privilege('trail_server_api','trail_server.managed_groups','id','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.managed_groups','name','INSERT')
    AND NOT has_column_privilege('trail_server_api','trail_server.managed_groups','recorded_at_utc','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.managed_devices','id','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.managed_devices','name','INSERT')
    AND NOT has_column_privilege('trail_server_api','trail_server.managed_devices','recorded_at_utc','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.device_memberships','group_id','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.device_memberships','device_id','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.device_memberships','actor_id','INSERT')
    AND NOT has_column_privilege('trail_server_api','trail_server.device_memberships','recorded_at_utc','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_requests','actor_id','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_requests','request_id','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_requests','payload_hash','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_requests','result_id','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_audit','audit_id','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_audit','actor_id','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_audit','action','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_audit','target_id','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_audit','group_id','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_audit','authority_confirmed','INSERT')
    AND NOT has_column_privilege('trail_server_api','trail_server.record_audit','recorded_at_utc','INSERT')
    AND has_function_privilege('trail_server_api','trail_server.lock_record_actor(uuid)','EXECUTE')")"
  [[ "${managed_privileges}" == 't' ]] || fail 'restored managed-record grants are not least privilege'
fi
if (( schema_version >= 4 )); then
  lifecycle_privileges="$(docker exec "${RESTORE_CONTAINER}" psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --username trail_restore_admin --dbname trail_restore --command "SELECT
    has_table_privilege('trail_server_api','trail_server.record_deletions','SELECT')
    AND has_table_privilege('trail_server_api','trail_server.record_deletions','INSERT')
    AND NOT has_table_privilege('trail_server_api','trail_server.record_deletions','UPDATE,DELETE')
    AND has_table_privilege('trail_server_api','trail_server.managed_groups','DELETE')
    AND has_table_privilege('trail_server_api','trail_server.managed_devices','DELETE')
    AND has_table_privilege('trail_server_api','trail_server.device_memberships','DELETE')
    AND has_table_privilege('trail_server_api','trail_server.record_audit','DELETE')
    AND NOT has_table_privilege('trail_server_api','trail_server.record_requests','UPDATE')
    AND has_column_privilege('trail_server_api','trail_server.record_requests','retired','UPDATE')
    AND has_column_privilege('trail_server_api','trail_server.record_requests','payload_hash','UPDATE')
    AND NOT has_column_privilege('trail_server_api','trail_server.record_requests','request_id','UPDATE')
    AND has_column_privilege('trail_server_api','trail_server.record_requests','retired','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_requests','resource_kind','INSERT')
    AND has_column_privilege('trail_server_api','trail_server.record_requests','resource_group','INSERT')
    AND has_function_privilege('trail_server_api','trail_server.lock_record_target(text,uuid)','EXECUTE')")"
  [[ "${lifecycle_privileges}" == 't' ]] || fail 'restored record-lifecycle grants are not least privilege'
fi
restored_note_count="$(docker exec "${RESTORE_CONTAINER}" psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --username trail_restore_admin --dbname trail_restore --command 'SELECT count(*) FROM trail_server.operator_notes')"
[[ "${restored_note_count}" == "${expected_note_count}" ]] || fail 'restored operator-note count does not match the manifest'
restored_state_sha256="$(state_digest)"
[[ "${restored_state_sha256}" == "${expected_state_sha256}" ]] || fail 'restored database state does not match the source-state digest'
if (( schema_version >= 3 )); then
  restored_managed_state_sha256="$(managed_state_digest "${schema_version}")"
  [[ "${restored_managed_state_sha256}" == "${expected_managed_state_sha256}" ]] || fail 'restored managed state does not match the source-state digest'
fi
restored_schema_sha256="$(docker exec "${RESTORE_CONTAINER}" pg_dump --schema-only --no-owner --no-privileges --schema=trail_server --username trail_restore_admin --dbname trail_restore | sed -e '/^\\restrict /d' -e '/^\\unrestrict /d' | sha256sum | cut -d ' ' -f 1)"
[[ "${restored_schema_sha256}" == "${expected_schema_sha256}" ]] || fail 'restored schema definition does not match the source schema digest'

live_volume_after="$(docker inspect "${LIVE_CONTAINER}" --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}')"
[[ "${live_volume_after}" == "${live_volume_before}" ]] || fail 'live database volume attachment changed during restore proof'
live_volume_identity_after="$(docker volume inspect "${LIVE_VOLUME}" --format '{{.Name}}|{{.Mountpoint}}|{{.CreatedAt}}')"
[[ "${live_volume_identity_after}" == "${live_volume_identity_before}" ]] || fail 'live database volume identity changed during restore proof'

cleanup_restore_strict

printf 'TRAIL_SERVER_RESTORE_RESULT=PASS schema=%s operator_notes=%s state_sha256=%s live_volume=%s\n' \
  "${restored_schema_version}" "${restored_note_count}" "${restored_state_sha256}" "${live_volume_after}"
