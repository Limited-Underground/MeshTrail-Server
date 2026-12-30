#!/usr/bin/env bash
set -Eeuo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly ADMIN_TOKEN_FILE='/etc/trail-server/secrets/admin-token'
readonly MAP_ROOT='/var/lib/trail-server/maps'

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

pass() {
  printf 'PASS: %s\n' "$*"
}

[[ ${EUID} -eq 0 ]] || fail "run this verifier as root"
# shellcheck source=app-profile.sh
source "${SCRIPT_DIR}/app-profile.sh"
select_app_profile /etc/trail-server/host-profile.env /etc/caddy/Caddyfile
[[ $# == 0 || "$1" == "$app_profile" ]] || fail "application profile changed during update"
[[ -r "${ADMIN_TOKEN_FILE}" ]] || fail "administrator token is unavailable"
[[ "$(stat --format='%u:%g:%a' "${ADMIN_TOKEN_FILE}")" == '0:1654:440' ]] \
  || fail "administrator token must be owned by root, readable by only root and the API group"
admin_token="$(< "${ADMIN_TOKEN_FILE}")"
[[ "${admin_token}" =~ ^[0-9a-f]{64}$ ]] \
  || fail "administrator token has an invalid format"
if [[ "${admin_token:0:1}" == '0' ]]; then
  wrong_admin_token="$(printf '1%.0s' {1..64})"
else
  wrong_admin_token="$(printf '0%.0s' {1..64})"
fi

admin_curl() {
  local token="$1"
  shift
  curl --config - "$@" \
    <<<"header = \"Authorization: Bearer ${token}\""
}

app_compose ps --status running --services \
  | grep -qx 'trail-server-api' \
  || fail "Trail Server API container is not running"
pass "Trail Server API container running"

app_compose ps --status running --services \
  | grep -qx 'trail-server-db' \
  || fail "Trail Server database container is not running"
pass "Trail Server database container running"

for attempt in {1..30}; do
  body="$(curl --fail --silent --show-error http://127.0.0.1/api/health 2>/dev/null)" \
    && break
  [[ ${attempt} -lt 30 ]] || fail "Caddy API health route is unavailable"
  sleep 1
done
grep -Fq '"service":"limited-underground-trail-server"' <<<"${body}" \
  || fail "unexpected service identity"
grep -Fq '"operational":false' <<<"${body}" \
  || fail "service must not claim operational readiness"
# A Gateway may or may not be on the link while the app is checked.
grep -Fq '"radio":{"status":"unavailable","reason":"not-configured"}' <<<"${body}" \
  || grep -Fq '"radio":{"status":"connected","reason":"gateway-link"}' <<<"${body}" \
  || fail "radio must report a linked Gateway or none"
grep -Fq '"database":{"status":"ready"' <<<"${body}" \
  || fail "database must report ready"
grep -Fq "\"schemaVersion\":$app_schema," <<<"${body}" \
  || fail "database schema version $app_schema is missing"
grep -Eq '"startupCount":[1-9][0-9]*' <<<"${body}" \
  || fail "database startup probe was not recorded"
pass "bounded non-operational API and database health response"

unauthenticated_status="$(curl --silent --output /dev/null --write-out '%{http_code}' \
  'http://127.0.0.1/api/admin/v1/operator-notes?limit=1')"
[[ "${unauthenticated_status}" == '401' ]] \
  || fail "operator-note route must reject anonymous access"
wrong_token_status="$(admin_curl "${wrong_admin_token}" \
  --silent --output /dev/null --write-out '%{http_code}' \
  'http://127.0.0.1/api/admin/v1/operator-notes?limit=1')"
[[ "${wrong_token_status}" == '401' ]] \
  || fail "operator-note route must reject an incorrect administrator token"
for protected_target in \
  '--request POST http://127.0.0.1/api/admin/v1/operator-notes' \
  'http://127.0.0.1/api/admin/v1/operator-notes/00000000-0000-0000-0000-000000000001' \
  '--request PUT http://127.0.0.1/api/admin/v1/operator-notes'; do
  read -r -a protected_arguments <<<"${protected_target}"
  protected_status="$(curl --silent --output /dev/null --write-out '%{http_code}' \
    "${protected_arguments[@]}")"
  [[ "${protected_status}" == '401' ]] \
    || fail "operator-note route prefix must authenticate before endpoint processing"
done
notes_body="$(admin_curl "${admin_token}" --fail --silent --show-error \
  'http://127.0.0.1/api/admin/v1/operator-notes?limit=1')" \
  || fail "bounded operator-note list route is unavailable"
[[ "${notes_body}" == \[*\] ]] \
  || fail "operator-note list route returned an unexpected representation"
pass "authenticated bounded operator-note read route"
unset wrong_admin_token protected_target protected_arguments protected_status

console_body="$(curl --fail --silent --show-error http://127.0.0.1/)" \
  || fail "same-origin development console is unavailable"
grep -Fq 'id="note-form"' <<<"${console_body}" \
  || fail "deployed console is missing the operator-note interaction"
grep -Fq 'Stored on this server. Not transmitted to Trail devices.' <<<"${console_body}" \
  || fail "deployed console is missing the local-only note boundary"
pass "matching same-origin operator-note console"

published="$(docker ps --filter name=trail-server-api --format '{{.Ports}}')"
grep -Fq '127.0.0.1:5080->8080/tcp' <<<"${published}" \
  || fail "API is not published only on host loopback"
grep -Fq '127.0.0.1:5443->8443/tcp' <<<"${published}" \
  || fail "the Gateways' secure link is not published on host loopback"
[[ "$(curl --insecure --silent --max-time 10 --output /dev/null --write-out '%{http_code}' https://127.0.0.1:5443/api/health || true)" == '404' ]] \
  || printf "WARNING: the Gateways' secure link does not answer; the admin screen says why\n" >&2
grep -Fq '127.0.0.1:5444->8444/tcp' <<<"${published}" \
  || fail "the encrypted pages are not published on host loopback"
web_ready() { for _ in {1..15}; do curl --silent --max-time 10 http://127.0.0.1:5080/api/web/v1/secure | grep -Fq '"ready":true' && return 0; sleep 2; done; return 1; }
web_ready \
  || printf "WARNING: the encrypted pages are not ready; Server > Access on the admin screen says why\n" >&2
if grep -Eq '0\.0\.0\.0:|\[::\]:' <<<"${published}"; then
  fail "API container publishes to all host interfaces"
fi
pass "loopback-only container publication"

[[ ! -L "${MAP_ROOT}" && -d "${MAP_ROOT}" ]] \
  || fail "isolated map storage root is missing or symbolic"
[[ "$(stat --format='%u:%g:%a' "${MAP_ROOT}")" == '1654:1654:700' ]] \
  || fail "map storage root must be private to the API identity"
map_mount="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/trail-server/maps"}}{{.Type}}|{{.Source}}|{{.RW}}{{end}}{{end}}' trail-server-api)"
[[ "${map_mount}" == 'bind|/var/lib/trail-server/maps|true' ]] \
  || fail "API map mount is absent or not the isolated persistent root"
pass "private persistent map storage mount"

database_published="$(docker port trail-server-db 5432/tcp 2>/dev/null || true)"
[[ -z "${database_published}" ]] \
  || fail "database port must not be published on the host"
pass "database has no host port"

bounded_roles="$(docker exec trail-server-db psql \
  --no-psqlrc --tuples-only --no-align \
  --username trail_server --dbname trail_server \
  --command "SELECT count(*) FROM pg_roles WHERE rolname IN ('trail_server_migration', 'trail_server_api') AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls")"
[[ "${bounded_roles}" == '2' ]] \
  || fail "migration and API roles must have bounded role attributes"

membership_edges="$(docker exec trail-server-db psql \
  --no-psqlrc --tuples-only --no-align \
  --username trail_server --dbname trail_server \
  --command "SELECT count(*) FROM pg_auth_members WHERE roleid IN (SELECT oid FROM pg_roles WHERE rolname IN ('trail_server_migration', 'trail_server_api')) OR member IN (SELECT oid FROM pg_roles WHERE rolname IN ('trail_server_migration', 'trail_server_api'))")"
[[ "${membership_edges}" == '0' ]] \
  || fail "migration and API roles must have no membership edges"

migration_privileges="$(docker exec trail-server-db psql \
  --no-psqlrc --tuples-only --no-align \
  --username trail_server --dbname trail_server \
  --command "SELECT has_database_privilege('trail_server_migration', 'trail_server', 'CONNECT'), has_database_privilege('trail_server_migration', 'trail_server', 'CREATE'), has_database_privilege('trail_server_migration', 'trail_server', 'TEMP'), has_schema_privilege('trail_server_migration', 'trail_server', 'USAGE'), has_schema_privilege('trail_server_migration', 'trail_server', 'CREATE')")"
[[ "${migration_privileges}" == 't|f|f|t|t' ]] \
  || fail "migration role must be confined to its owned application schema"

api_privileges="$(docker exec trail-server-db psql \
  --no-psqlrc --tuples-only --no-align \
  --username trail_server --dbname trail_server \
  --command "SELECT has_database_privilege('trail_server_api', 'trail_server', 'CONNECT'), has_database_privilege('trail_server_api', 'trail_server', 'CREATE'), has_database_privilege('trail_server_api', 'trail_server', 'TEMP'), has_schema_privilege('trail_server_api', 'trail_server', 'USAGE'), has_schema_privilege('trail_server_api', 'trail_server', 'CREATE'), has_table_privilege('trail_server_api', 'trail_server.schema_migrations', 'SELECT'), has_table_privilege('trail_server_api', 'trail_server.schema_migrations', 'INSERT'), has_table_privilege('trail_server_api', 'trail_server.runtime_probe', 'SELECT'), has_table_privilege('trail_server_api', 'trail_server.runtime_probe', 'INSERT'), has_table_privilege('trail_server_api', 'trail_server.runtime_probe', 'UPDATE'), has_table_privilege('trail_server_api', 'trail_server.runtime_probe', 'DELETE'), has_column_privilege('trail_server_api', 'trail_server.runtime_probe', 'startup_count', 'UPDATE'), has_column_privilege('trail_server_api', 'trail_server.runtime_probe', 'last_started_at_utc', 'UPDATE'), has_column_privilege('trail_server_api', 'trail_server.runtime_probe', 'id', 'UPDATE'), has_column_privilege('trail_server_api', 'trail_server.runtime_probe', 'initialized_at_utc', 'UPDATE'), (SELECT nspowner = (SELECT oid FROM pg_roles WHERE rolname = 'trail_server_migration') FROM pg_namespace WHERE nspname = 'trail_server'), (SELECT relowner = (SELECT oid FROM pg_roles WHERE rolname = 'trail_server_migration') FROM pg_class WHERE oid = 'trail_server.schema_migrations'::regclass), (SELECT relowner = (SELECT oid FROM pg_roles WHERE rolname = 'trail_server_migration') FROM pg_class WHERE oid = 'trail_server.runtime_probe'::regclass), has_table_privilege('trail_server_api', 'trail_server.operator_notes', 'SELECT'), has_table_privilege('trail_server_api', 'trail_server.operator_notes', 'INSERT'), has_table_privilege('trail_server_api', 'trail_server.operator_notes', 'UPDATE'), has_table_privilege('trail_server_api', 'trail_server.operator_notes', 'DELETE'), has_table_privilege('trail_server_api', 'trail_server.operator_notes', 'TRUNCATE'), has_table_privilege('trail_server_api', 'trail_server.operator_notes', 'REFERENCES'), has_table_privilege('trail_server_api', 'trail_server.operator_notes', 'TRIGGER'), has_column_privilege('trail_server_api', 'trail_server.operator_notes', 'note_id', 'INSERT'), has_column_privilege('trail_server_api', 'trail_server.operator_notes', 'idempotency_key', 'INSERT'), has_column_privilege('trail_server_api', 'trail_server.operator_notes', 'category', 'INSERT'), has_column_privilege('trail_server_api', 'trail_server.operator_notes', 'summary', 'INSERT'), has_column_privilege('trail_server_api', 'trail_server.operator_notes', 'details', 'INSERT'), has_column_privilege('trail_server_api', 'trail_server.operator_notes', 'recorded_at_utc', 'INSERT'), (SELECT relowner = (SELECT oid FROM pg_roles WHERE rolname = 'trail_server_migration') FROM pg_class WHERE oid = 'trail_server.operator_notes'::regclass)")"
[[ "${api_privileges}" == 't|f|f|t|f|t|f|t|f|f|f|t|t|f|f|t|t|t|t|f|f|f|f|f|f|t|t|t|t|t|f|t' ]] \
  || fail "database ownership or least-privilege API grants are incorrect"
public_note_privileges="$(docker exec trail-server-db psql \
  --no-psqlrc --tuples-only --no-align \
  --username trail_server --dbname trail_server \
  --command "SELECT count(*) FROM information_schema.role_table_grants WHERE table_schema = 'trail_server' AND table_name = 'operator_notes' AND grantee = 'PUBLIC'")"
[[ "${public_note_privileges}" == '0' ]] \
  || fail "operator notes must grant no table privileges to PUBLIC"
pass "separate migration ownership and least-privilege API grants"

systemctl show docker.service --property=After --value \
  | grep -qw 'nftables.service' \
  || fail "Docker is not ordered after nftables"
systemctl show docker.service --property=PartOf --value \
  | grep -qw 'nftables.service' \
  || fail "Docker restart is not coupled to nftables"
pass "Docker nftables recovery coupling"

printf '\nTRAIL_SERVER_APP_RESULT=PASS\n'
