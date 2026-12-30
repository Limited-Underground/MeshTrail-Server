#!/usr/bin/env bash
set -Eeuo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
migration="${script_dir}/V004__record_lifecycle.sql"
expected='9e4d352eac1b6c796ad6eb7fc94886ea85d45a1dd6ef0e1d428656809c99414e'
[[ $# -eq 0 || ( $# -eq 1 && "$1" == '--validate-only' ) ]] || { echo 'Invalid lifecycle migration argument' >&2; exit 1; }
[[ "$(sha256sum "$migration" | cut -d ' ' -f 1)" == "$expected" ]] || { echo 'Record-lifecycle migration checksum refused' >&2; exit 1; }
stored="$(psql --no-psqlrc -At --set ON_ERROR_STOP=1 -c "SELECT migration_name || ':' || source_sha256 FROM trail_server.schema_migrations WHERE version=4")"
if [[ -n "$stored" && "$stored" != "V004__record_lifecycle.sql:$expected" ]]; then echo 'Record-lifecycle ledger mismatch' >&2; exit 1; fi
[[ "${1:-}" != '--validate-only' ]] || exit 0
if [[ -z "$stored" ]]; then
  rendered="$(mktemp)"
  trap 'rm -f -- "$rendered"' EXIT
  sed "s/__MIGRATION_CHECKSUM__/$expected/" "$migration" > "$rendered"
  psql --no-psqlrc --set ON_ERROR_STOP=1 --single-transaction --file "$rendered"
fi
applied="$(psql --no-psqlrc -At --set ON_ERROR_STOP=1 -c "SELECT migration_name || ':' || source_sha256 FROM trail_server.schema_migrations WHERE version=4")"
[[ "$applied" == "V004__record_lifecycle.sql:$expected" ]] || { echo 'Record-lifecycle ledger verification failed' >&2; exit 1; }
# Run after schema3 grant reconciliation on every invocation.
psql --no-psqlrc --set ON_ERROR_STOP=1 <<'SQL'
BEGIN;
REVOKE ALL ON FUNCTION trail_server.lock_record_target(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION trail_server.lock_record_target(text,uuid) TO trail_server_api;
REVOKE ALL ON trail_server.record_deletions FROM PUBLIC,trail_server_api;
GRANT SELECT,INSERT ON trail_server.record_deletions TO trail_server_api;
GRANT DELETE ON trail_server.managed_groups,trail_server.managed_devices,trail_server.device_memberships,trail_server.record_audit TO trail_server_api;
GRANT UPDATE(retired,payload_hash) ON trail_server.record_requests TO trail_server_api;
GRANT INSERT(resource_kind,resource_group,retired) ON trail_server.record_requests TO trail_server_api;
COMMIT;
SQL
printf 'TRAIL_SERVER_RECORD_LIFECYCLE_MIGRATION_RESULT=PASS version=4\n'
