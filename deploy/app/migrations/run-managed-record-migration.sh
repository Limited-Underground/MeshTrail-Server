#!/usr/bin/env bash
set -Eeuo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
migration="${script_dir}/V003__managed_records.sql"
expected='2c0ba7206188e5bc67f9f0b421c0957463c7739759dc45c0badf4a0086e6735a'
[[ "$(sha256sum "$migration" | cut -d ' ' -f 1)" == "$expected" ]] || { echo 'Managed-record migration checksum refused' >&2; exit 1; }
stored="$(psql --no-psqlrc -At --set ON_ERROR_STOP=1 -c 'SELECT source_sha256 FROM trail_server.schema_migrations WHERE version=3')"
if [[ -n "$stored" && "$stored" != "$expected" ]]; then echo 'Managed-record ledger mismatch' >&2; exit 1; fi
if [[ -z "$stored" ]]; then
  sed "s/__MIGRATION_CHECKSUM__/$expected/" "$migration" > /tmp/V003__managed_records.sql
  psql --no-psqlrc --set ON_ERROR_STOP=1 --single-transaction --file /tmp/V003__managed_records.sql
fi
# Reconcile only schema3 grants atomically. The base runner independently
# reconciles its legacy tables after this helper has succeeded.
psql --no-psqlrc --set ON_ERROR_STOP=1 <<'SQL'
BEGIN;
REVOKE ALL ON trail_server.named_accounts,trail_server.named_sessions,trail_server.managed_groups,trail_server.managed_devices,trail_server.device_memberships,trail_server.record_requests,trail_server.record_audit FROM trail_server_api;
GRANT SELECT ON trail_server.named_accounts TO trail_server_api;
GRANT SELECT,INSERT,DELETE ON trail_server.named_sessions TO trail_server_api;
GRANT SELECT ON trail_server.managed_groups,trail_server.managed_devices,trail_server.device_memberships,trail_server.record_requests,trail_server.record_audit TO trail_server_api;
GRANT INSERT(id,name) ON trail_server.managed_groups,trail_server.managed_devices TO trail_server_api;
GRANT INSERT(group_id,device_id,actor_id) ON trail_server.device_memberships TO trail_server_api;
GRANT INSERT(actor_id,request_id,payload_hash,result_id) ON trail_server.record_requests TO trail_server_api;
GRANT INSERT(audit_id,actor_id,action,target_id,group_id,authority_confirmed) ON trail_server.record_audit TO trail_server_api;
GRANT EXECUTE ON FUNCTION trail_server.lock_record_actor(uuid) TO trail_server_api;
COMMIT;
SQL
printf 'TRAIL_SERVER_MANAGED_RECORD_MIGRATION_RESULT=PASS version=3\n'
