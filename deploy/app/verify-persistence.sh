#!/usr/bin/env bash
set -Eeuo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly SECRET_DIR='/etc/trail-server/secrets'
readonly LEGACY_DATABASE_PASSWORD_FILE="${SECRET_DIR}/database-password"
readonly LEGACY_DATABASE_PGPASS_FILE="${SECRET_DIR}/database-pgpass"
readonly DATABASE_BOOTSTRAP_PASSWORD_FILE="${SECRET_DIR}/database-bootstrap-password"
readonly DATABASE_BOOTSTRAP_PGPASS_FILE="${SECRET_DIR}/database-bootstrap-pgpass"
readonly ADMIN_TOKEN_FILE="${SECRET_DIR}/admin-token"
readonly VERIFICATION_BODY='{"idempotencyKey":"00000000-0000-0000-0000-000000020002","category":"maintenance","summary":"Persistence verification","details":"Bounded non-operational verifier record."}'
readonly CONFLICT_BODY='{"idempotencyKey":"00000000-0000-0000-0000-000000020002","category":"maintenance","summary":"Conflicting verifier content","details":"Must not replace the accepted record."}'
CONCURRENT_DIR=''

cleanup() {
  if [[ -n "${CONCURRENT_DIR}" && -d "${CONCURRENT_DIR}" ]]; then
    rm -rf -- "${CONCURRENT_DIR}"
  fi
}

trap cleanup EXIT

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

health_body() {
  curl --fail --silent --show-error http://127.0.0.1/api/health
}

admin_curl() {
  curl --config - "$@" \
    <<<"header = \"Authorization: Bearer ${admin_token}\""
}

post_note() {
  local body="$1"
  admin_curl --silent --show-error \
    --header 'Content-Type: application/json' \
    --header 'X-Trail-Prototype-Request: 1' \
    --data "${body}" \
    --write-out $'\n%{http_code}' \
    http://127.0.0.1/api/admin/v1/operator-notes
}

get_note() {
  local note_id="$1"
  admin_curl --fail --silent --show-error \
    "http://127.0.0.1/api/admin/v1/operator-notes/${note_id}"
}

json_string() {
  local key="$1"
  sed -n "s/.*\"${key}\":\"\([^\"]*\)\".*/\1/p"
}

json_number() {
  local key="$1"
  sed -n "s/.*\"${key}\":\([0-9][0-9]*\).*/\1/p"
}

[[ ${EUID} -eq 0 ]] || fail "run this verifier as root"
# shellcheck source=app-profile.sh
source "${SCRIPT_DIR}/app-profile.sh"
select_app_profile /etc/trail-server/host-profile.env /etc/caddy/Caddyfile
[[ -r "${ADMIN_TOKEN_FILE}" ]] || fail "administrator token is unavailable"
admin_token="$(< "${ADMIN_TOKEN_FILE}")"
[[ "${admin_token}" =~ ^[0-9a-f]{64}$ ]] \
  || fail "administrator token has an invalid format"

"${SCRIPT_DIR}/verify-app.sh" "$app_profile"
before="$(health_body)"
initialized_before="$(json_string initializedAtUtc <<<"${before}")"
starts_before="$(json_number startupCount <<<"${before}")"
[[ -n "${initialized_before}" && -n "${starts_before}" ]] \
  || fail "could not read the initial persistence probe"

initial_result="$(post_note "${VERIFICATION_BODY}")"
initial_status="${initial_result##*$'\n'}"
initial_body="${initial_result%$'\n'*}"
[[ "${initial_status}" == '200' || "${initial_status}" == '201' ]] \
  || fail "could not create or confirm the fixed operator-note verifier record"
note_id="$(sed -n 's/.*"noteId":"\([0-9a-f-]*\)".*/\1/p' <<<"${initial_body}")"
[[ "${note_id}" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] \
  || fail "operator-note verifier returned an invalid note identity"

retry_result="$(post_note "${VERIFICATION_BODY}")"
retry_status="${retry_result##*$'\n'}"
retry_body="${retry_result%$'\n'*}"
[[ "${retry_status}" == '200' && "${retry_body}" == "${initial_body}" ]] \
  || fail "operator-note idempotent replay did not return the same record"

conflict_result="$(post_note "${CONFLICT_BODY}")"
conflict_status="${conflict_result##*$'\n'}"
conflict_body="${conflict_result%$'\n'*}"
[[ "${conflict_status}" == '409' ]] \
  || fail "operator-note conflicting replay was not rejected"
grep -Fq '"code":"idempotency_conflict"' <<<"${conflict_body}" \
  || fail "operator-note conflict returned an unexpected error"

stored_before="$(get_note "${note_id}")"
[[ "${stored_before}" == "${initial_body}" ]] \
  || fail "operator-note verifier record changed before recreation"

note_list="$(admin_curl --fail --silent --show-error \
  'http://127.0.0.1/api/admin/v1/operator-notes?limit=100')"
grep -Fq "\"noteId\":\"${note_id}\"" <<<"${note_list}" \
  || fail "operator-note verifier record is absent from the bounded list"

for method in PUT PATCH DELETE; do
  method_status="$(admin_curl --silent --output /dev/null --write-out '%{http_code}' \
    --request "${method}" \
    http://127.0.0.1/api/admin/v1/operator-notes)"
  [[ "${method_status}" == '405' ]] \
    || fail "operator-note ${method} must remain unavailable"
done

CONCURRENT_DIR="$(mktemp -d)"
for worker in 1 2 3 4; do
  post_note "${VERIFICATION_BODY}" > "${CONCURRENT_DIR}/${worker}" &
done
wait
for worker in 1 2 3 4; do
  concurrent_result="$(< "${CONCURRENT_DIR}/${worker}")"
  concurrent_status="${concurrent_result##*$'\n'}"
  concurrent_body="${concurrent_result%$'\n'*}"
  [[ "${concurrent_status}" == '200' && "${concurrent_body}" == "${initial_body}" ]] \
    || fail "concurrent operator-note replay did not converge on one record"
done
cleanup
CONCURRENT_DIR=''

app_compose down --remove-orphans
app_compose up --detach
"${SCRIPT_DIR}/verify-app.sh" "$app_profile"

after="$(health_body)"
initialized_after="$(json_string initializedAtUtc <<<"${after}")"
starts_after="$(json_number startupCount <<<"${after}")"

[[ "${initialized_after}" == "${initialized_before}" ]] \
  || fail "database initialization identity did not survive container recreation"
(( starts_after > starts_before )) \
  || fail "database startup count did not advance after container recreation"

stored_after="$(get_note "${note_id}")"
[[ "${stored_after}" == "${stored_before}" ]] \
  || fail "operator-note verifier record did not survive container recreation unchanged"

volume_name="$(docker inspect trail-server-db --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}')"
[[ "${volume_name}" == 'trail-server-postgres-data' ]] \
  || fail "database is not using the accepted named volume"

# Retire the first credential paths only after the replacement stack survives
# container recreation with the accepted named volume. Any mismatch preserves
# both legacy files and fails closed for operator review.
if [[ -e "${LEGACY_DATABASE_PASSWORD_FILE}" ]]; then
  cmp --silent "${LEGACY_DATABASE_PASSWORD_FILE}" \
    "${DATABASE_BOOTSTRAP_PASSWORD_FILE}" \
    || fail "Refusing to remove a mismatched legacy database credential"
fi
if [[ -e "${LEGACY_DATABASE_PGPASS_FILE}" ]]; then
  cmp --silent "${LEGACY_DATABASE_PGPASS_FILE}" \
    "${DATABASE_BOOTSTRAP_PGPASS_FILE}" \
    || fail "Refusing to remove a mismatched legacy database pgpass"
fi
rm -f -- "${LEGACY_DATABASE_PASSWORD_FILE}" "${LEGACY_DATABASE_PGPASS_FILE}"

printf '\nTRAIL_SERVER_PERSISTENCE_RESULT=PASS schema=%s startup_before=%s startup_after=%s\n' \
  "$app_schema" "${starts_before}" "${starts_after}"
