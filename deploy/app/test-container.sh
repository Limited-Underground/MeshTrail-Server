#!/usr/bin/env bash
# CI only: build the API image and run the real compose stack with throwaway
# secrets, then exercise health, notes and the Gateway link. Never run on a server.
set -Eeuo pipefail

[[ "${GITHUB_ACTIONS:-}" == 'true' && ${EUID} -eq 0 ]] || { echo 'CI runner only' >&2; exit 1; }
readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly REPOSITORY_ROOT="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"
readonly SECRETS='/etc/trail-server/secrets'
readonly BASE='http://127.0.0.1:5080'
readonly NOTES="${BASE}/api/admin/v1/operator-notes"
[[ ! -e "${SECRETS}" ]] || { echo 'secrets already exist; refusing' >&2; exit 1; }

compose() { docker compose --file "${SCRIPT_DIR}/compose.yaml" "$@"; }
finish() {
  local code=$?
  if [[ ${code} -ne 0 ]]; then compose ps --all; compose logs --no-color --tail 60; fi
  compose down --volumes >/dev/null 2>&1 || true
  exit "${code}"
}
fail() { echo "FAIL: $*" >&2; exit 1; }
trap finish EXIT

# Same files, owners and modes as install-app.sh.
install -d -m 0700 "${SECRETS}"
umask 077
for name in database-bootstrap-password database-migration-password database-api-password admin-token; do
  openssl rand -hex 32 > "${SECRETS}/${name}"
done
printf 'trail-server-db:5432:trail_server:trail_server:%s\n' "$(< "${SECRETS}/database-bootstrap-password")" > "${SECRETS}/database-bootstrap-pgpass"
printf 'trail-server-db:5432:trail_server:trail_server_migration:%s\n' "$(< "${SECRETS}/database-migration-password")" > "${SECRETS}/database-migration-pgpass"
chmod 0400 "${SECRETS}"/*
chown root:1654 "${SECRETS}/database-api-password" "${SECRETS}/admin-token"
chmod 0440 "${SECRETS}/database-api-password" "${SECRETS}/admin-token"
install -d -o root -g root -m 0755 /var/lib/trail-server
install -d -o 1654 -g 1654 -m 0700 /var/lib/trail-server/maps /var/lib/trail-server/settings /var/lib/trail-server/web

compose up --detach --build

for attempt in {1..60}; do
  health="$(curl --fail --silent "${BASE}/api/health" || true)"
  [[ "${health}" == *'"database":{"status":"ready"'* ]] && break
  [[ ${attempt} -lt 60 ]] || fail "database never became ready: ${health}"
  sleep 1
done
echo "PASS: API image starts and reads the database"
docker exec trail-server-api dotnet --list-runtimes

token="$(< "${SECRETS}/admin-token")"
note() { # expected status, then curl arguments
  local expected="$1" status; shift
  status="$(curl --silent --output /tmp/note-response --write-out '%{http_code}' --config - \
    --header 'Content-Type: application/json' --header 'X-Trail-Prototype-Request: 1' "$@" "${NOTES}" \
    <<<"header = \"Authorization: Bearer ${token}\"")"
  [[ "${status}" == "${expected}" ]] || fail "operator note: expected ${expected}, got ${status}: $(< /tmp/note-response)"
}
body='{"idempotencyKey":"11111111-2222-4333-8444-555555555555","category":"general","summary":"container test"}'
note 201 --data "${body}"
note 200 --data "${body}"
note 409 --data "${body/container test/changed}"
note 400 --data '{"unknown":1}'
note 400 --data '{broken'
head --bytes 4000 /dev/zero | tr '\0' ' ' > /tmp/large-body
note 413 --data-binary @/tmp/large-body
note 413 --header 'Transfer-Encoding: chunked' --data-binary @/tmp/large-body
note 200 --get
grep -Fq 'container test' /tmp/note-response || fail 'saved note is missing from the list'
echo "PASS: operator notes write, read and reject as before"

node "${REPOSITORY_ROOT}/tools/gateway-link-client.mjs" "${BASE}" --position 'CI test,12.30,-45.70' --text 'CI test,kept message'
if curl --fail --silent "${BASE}/api/live/v1/positions" | grep -Fq 'CI test'; then fail 'a position without a group is public'; fi

# The admin screen's settings, positions and messages outlive the container. Made-up coordinates.
sleep 3 # positions are written within 2 seconds
jar="$(mktemp)"
admin() { curl --fail --silent --cookie "${jar}" --header 'X-MeshTrail-Admin: 1' --header 'Content-Type: application/json' "$@"; }
admin --cookie-jar "${jar}" --data @- "${BASE}/api/admin/v1/session" <<<"{\"code\":\"${token}\"}" >/dev/null || fail 'admin sign-in failed'
admin "${BASE}/api/admin/v1/positions" | grep -Fq 'CI test' || fail 'Gateway link position is missing'
echo "PASS: Gateway link position arrives, for admins only"
admin --request PUT --data '{"location":{"lat":12.5,"lon":-45.25},"units":"km","positionsAdminsOnly":true}' "${BASE}/api/admin/v1/settings" >/dev/null || fail 'settings were not saved'
compose up --detach --force-recreate --no-deps trail-server-api
for attempt in {1..60}; do curl --fail --silent --output /dev/null "${BASE}/api/health" && break; sleep 1; done
admin --cookie-jar "${jar}" --data @- "${BASE}/api/admin/v1/session" <<<"{\"code\":\"${token}\"}" >/dev/null || fail 'admin sign-in failed after the restart'
admin "${BASE}/api/admin/v1/gateway/state" | grep -Fq '"location":{"lat":12.5,"lon":-45.25},"units":"km"' || fail 'settings did not survive a new container'
state="$(admin "${BASE}/api/admin/v1/gateway/state")"
grep -Eq '"version":\{"number":"[0-9]+\.[0-9]+\.[0-9]+(-dev|-test|-demo)?"' <<<"${state}" || fail 'the server does not know its version'
grep -Fq '"text":"kept message"' <<<"${state}" && grep -Fq '"name":"CI test"' <<<"${state}" || fail 'positions or messages did not survive a new container'
[[ "$(stat --format='%u:%a' /var/lib/trail-server/settings/live-state.json)" == '1654:600' ]] || fail 'kept messages must be private to the API account'
echo "PASS: admin settings, positions and messages survive a new container"

# The secure Gateway link: the pretend Gateway with a key, and the same certificate in a new container.
cat > /tmp/secure.mjs <<JS
import { FakeGateway } from "${REPOSITORY_ROOT}/tools/fake-gateway.mjs";
import fs from "node:fs";
const { key, certificate } = JSON.parse(fs.readFileSync("/tmp/made.json", "utf8")), wrong = process.argv[2] === "wrong";
const gateway = new FakeGateway({ server: "https://127.0.0.1:5443", name: "CI secure", directMessages: true, key: wrong ? "0".repeat(64) : key, certificate });
const answer = await gateway.connect();
await gateway.disconnect();
if (wrong ? answer.code !== "key_refused" : answer.type !== "welcome" || answer.directMessages !== true) { console.error("unexpected answer: " + answer.type); process.exit(1); }
JS
admin --data '{"name":"CI secure","fresh":true}' "${BASE}/api/admin/v1/gateway/key" > /tmp/made.json || fail 'no key was made'
node /tmp/secure.mjs || fail 'the secure link does not work'
node /tmp/secure.mjs wrong || fail 'a wrong key is not refused'
[[ "$(curl --insecure --silent --output /dev/null --write-out '%{http_code}' https://127.0.0.1:5443/api/health)" == '404' ]] || fail 'the secure port has more than the Gateway link'
compose up --detach --force-recreate --no-deps trail-server-api
for attempt in {1..60}; do curl --fail --silent --output /dev/null "${BASE}/api/health" && break; sleep 1; done
node /tmp/secure.mjs || fail 'the certificate or the key did not survive a new container'
[[ "$(stat --format='%u:%a' /var/lib/trail-server/settings/server-certificate.pem)" == '1654:600' ]] || fail 'the private key must be private to the API account'
# To a file first: with a pipe, grep stopping early would count as "not found".
compose logs --no-color trail-server-api > /tmp/api.log 2>&1
[[ -s /tmp/api.log ]] || fail 'the API log is empty'
if grep -Fq "$(node -p 'JSON.parse(fs.readFileSync("/tmp/made.json")).key')" /tmp/api.log; then fail 'a key is in the log'; fi
rm -f /tmp/api.log /tmp/made.json /tmp/secure.mjs
admin --cookie-jar "${jar}" --data @- "${BASE}/api/admin/v1/session" <<<"{\"code\":\"${token}\"}" >/dev/null || fail 'admin sign-in failed'
echo "PASS: secure Gateway link"

# The encrypted pages, with only the certificate that people add trusted, at the address in it.
printf '192.168.1.50\n' > /var/lib/trail-server/settings/addresses; chmod 0644 /var/lib/trail-server/settings/addresses
for attempt in {1..40}; do curl --silent "${BASE}/api/web/v1/secure" | grep -Fq '"ready":true' && break; [[ ${attempt} -lt 40 ]] || fail 'the encrypted pages are not ready'; sleep 1; done
curl --fail --silent "${BASE}/api/web/v1/certificate" | openssl x509 -inform der -out /tmp/web.pem
page() { curl --silent --cacert /tmp/web.pem --connect-to "::127.0.0.1:5444" --output /dev/null --write-out '%{http_code}' "$1" || true; }
[[ "$(page https://192.168.1.50/map.html)" == 200 && "$(page https://192.168.1.50/setup.html)" == 200 && "$(page https://192.168.1.50/api/health)" == 200 ]] || fail 'the encrypted pages do not work'
[[ "$(page https://192.168.1.51/map.html)" == 000 && "$(page https://192.168.1.50/api/gateway/link)" == 404 ]] || fail 'the encrypted pages answer for more than their own address'
[[ "$(stat --format='%u:%a' /var/lib/trail-server/web/web-authority.pem)" == '1654:600' ]] || fail 'the private key of the pages must be private to the API account'
curl --silent "${BASE}/api/web/v1/check-code" | grep -Fq "$(openssl x509 -in /tmp/web.pem -noout -fingerprint -sha256 | tr -d ':' | cut -d= -f2 | cut -c1-20 | sed -E 's/(.{4})(.{4})(.{4})(.{4})(.{4})/\1 \2 \3 \4 \5/')" || fail 'the check code is not the start of the fingerprint'
[[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --header 'X-Forwarded-For: 192.168.1.77' "${BASE}/api/web/v1/check-code")" == 403 ]] || fail 'the check code is given to another device'
compose logs --no-color trail-server-api > /tmp/api.log 2>&1
if grep -Fq "$(sed -n '/PRIVATE KEY/{n;p;}' /var/lib/trail-server/web/web-authority.pem | head -1)" /tmp/api.log; then fail 'the private key of the pages is in the log'; fi
rm -f /tmp/api.log /tmp/web.pem
echo "PASS: encrypted pages"

# The host's own address, written as install-app.sh sets it up.
rm /var/lib/trail-server/settings/addresses
bash "${REPOSITORY_ROOT}/deploy/host/files/trail-server-address" once
grep -Fxq "$(ip -4 -oneline route get 192.0.2.1 | sed -E 's/.* src ([0-9.]+).*/\1/')" /var/lib/trail-server/settings/addresses || fail 'the server is not told its own address'
if grep -Eq "^($(ip -4 -oneline address show dev docker0 | awk '{ sub("/.*", "", $4); print $4 }')|127\..*)$" /var/lib/trail-server/settings/addresses; then fail "Docker's own address is in the list"; fi
[[ "$(stat --format='%u:%a' /var/lib/trail-server/settings/addresses)" == '0:644' ]] || fail 'the server cannot read its address'
echo "PASS: the server's own address"

# The daily backup, and what it holds restored beside the live data.
bash "${REPOSITORY_ROOT}/deploy/host/files/trail-server-daily-backup"
bundle="$(find /var/backups/trail-server/daily -mindepth 1 -maxdepth 1 -type d -name '20*Z')"
[[ "$(stat --format='%u:%a' "${bundle}")" == '0:700' ]] || fail 'a backup must be private to root'
(cd -- "${bundle}" && sha256sum --check --strict SHA256SUMS)
restored="$(mktemp -d)"
tar --extract --gzip --file "${bundle}/settings.tar.gz" --directory "${restored}"
cmp "${restored}/settings.json" /var/lib/trail-server/settings/settings.json && grep -Fq 'kept message' "${restored}/live-state.json" || fail 'the backup lacks the settings or messages'
cmp "${restored}/server-certificate.pem" /var/lib/trail-server/settings/server-certificate.pem && [[ -s "${restored}/gateway-keys.json" ]] || fail 'the backup lacks the certificate or the keys'
[[ -s "${restored}/addresses" ]] && ! grep -rlF "$(sed -n '/PRIVATE KEY/{n;p;}' /var/lib/trail-server/web/web-authority.pem | head -1)" "${restored}" || fail 'the private key of the pages must not be in a backup'
docker exec trail-server-db createdb --username trail_server restore_test
docker exec --interactive trail-server-db pg_restore --username trail_server --dbname restore_test --exit-on-error < "${bundle}/database.dump"
[[ "$(docker exec trail-server-db psql --username trail_server --dbname restore_test --tuples-only --no-align --command 'SELECT summary FROM trail_server.operator_notes')" == 'container test' ]] || fail 'the restored database lacks the note'
admin "${BASE}/api/admin/v1/gateway/state" | grep -Eq '"lastBackupUtc":"20' || fail 'the admin screen does not know about the backup'
for day in {1..15}; do install -d -m 0700 "$(printf '/var/backups/trail-server/daily/202001%02dT000000Z' "${day}")"; done
sleep 1 # backups are named by the second
bash "${REPOSITORY_ROOT}/deploy/host/files/trail-server-daily-backup"
[[ "$(find /var/backups/trail-server/daily -mindepth 1 -maxdepth 1 | wc -l)" == '14' && -d "${bundle}" ]] || fail 'the daily backup must keep the newest 14'
rm -rf "${restored}"
systemd-analyze verify "${REPOSITORY_ROOT}"/deploy/host/files/trail-server-daily-backup.timer 2>&1 | grep -v 'not executable' || true
echo "PASS: daily backup is complete, private and restores"

# Maps: the parts that come with the server, and a small made-up map brought as a file.
status() { curl --silent --output /dev/null --write-out '%{http_code}' "$@"; }
[[ "$(status "${BASE}/api/maps/v1/manifest")" == '404' ]] || fail 'there is a map before one was added'
[[ "$(status "${BASE}/api/maps/v1/parts/style.json")" == '200' ]] || fail 'the map style is not in the image'
area="$(mktemp)"
node "${REPOSITORY_ROOT}/tools/map-fixture.mjs" "${area}"
admin --header "Content-Type: application/octet-stream" --header "X-Map-Name: Example" --data-binary "@${area}" "${BASE}/api/admin/v1/maps/file" | grep -Fq '"ok":true' || fail 'a map from a file was not taken'
curl --fail --silent "${BASE}/api/maps/v1/manifest" | grep -Fq '"Street"' || fail 'the added map is not served'
rm -f "${area}" "${jar}"
echo "PASS: a map from a file is stored and served"

if compose logs --no-color trail-server-api | grep -iE 'gssapi|unhandled exception|cannot load library'; then
  fail 'unexpected library or crash message in the API log'
fi
[[ "$(docker inspect --format '{{.RestartCount}}' trail-server-api)" == '0' ]] || fail 'the API restarted'
SECONDS=0
compose stop trail-server-api
[[ "$(docker inspect --format '{{.State.ExitCode}}' trail-server-api)" == '0' && ${SECONDS} -lt 9 ]] \
  || fail 'the API did not stop cleanly'
echo 'CONTAINER_TEST_RESULT=PASS'
