#!/usr/bin/env bash
set -Eeuo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly REPOSITORY_ROOT="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"
readonly CONSOLE_SOURCE="${REPOSITORY_ROOT}/deploy/host/files/index.html"
readonly MAP_PAGE_SOURCE="${REPOSITORY_ROOT}/server/TrailServer.Api/wwwroot"
readonly DOCKER_DROP_IN_SOURCE="${SCRIPT_DIR}/docker-nftables.conf"
readonly SECRET_DIR='/etc/trail-server/secrets'
readonly MAP_PARENT='/var/lib/trail-server'
readonly MAP_ROOT="${MAP_PARENT}/maps"
readonly LEGACY_DATABASE_PASSWORD_FILE="${SECRET_DIR}/database-password"
readonly LEGACY_DATABASE_PGPASS_FILE="${SECRET_DIR}/database-pgpass"
readonly DATABASE_BOOTSTRAP_PASSWORD_FILE="${SECRET_DIR}/database-bootstrap-password"
readonly DATABASE_MIGRATION_PASSWORD_FILE="${SECRET_DIR}/database-migration-password"
readonly DATABASE_API_PASSWORD_FILE="${SECRET_DIR}/database-api-password"
readonly ADMIN_TOKEN_FILE="${SECRET_DIR}/admin-token"
readonly DATABASE_BOOTSTRAP_PGPASS_FILE="${SECRET_DIR}/database-bootstrap-pgpass"
readonly DATABASE_MIGRATION_PGPASS_FILE="${SECRET_DIR}/database-migration-pgpass"

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

[[ ${EUID} -eq 0 ]] || fail "run this installer as root"
# shellcheck source=app-profile.sh
source "${SCRIPT_DIR}/app-profile.sh"
select_app_profile /etc/trail-server/host-profile.env /etc/caddy/Caddyfile
[[ -r "${CONSOLE_SOURCE}" ]] || fail "Development console source is missing"
[[ -r "${DOCKER_DROP_IN_SOURCE}" ]] || fail "Docker nftables drop-in is missing"

caddy validate --config /etc/caddy/Caddyfile
app_compose config --quiet || fail "selected Compose profile is invalid"
install -d -m 0700 "${SECRET_DIR}"

# The API remains read-only except for this isolated, persistent map
# bind mount. Refuse an unexpected existing path instead of changing its owner.
[[ ! -L "${MAP_PARENT}" && ! -L "${MAP_ROOT}" ]] \
  || fail "map storage path cannot be a symbolic link"
if [[ ! -e "${MAP_PARENT}" ]]; then
  install -d -o root -g root -m 0755 "${MAP_PARENT}"
fi
[[ -d "${MAP_PARENT}" && "$(stat --format='%u:%g:%a' "${MAP_PARENT}")" == '0:0:755' ]] \
  || fail "map storage parent has unexpected ownership or mode"
if [[ ! -e "${MAP_ROOT}" ]]; then
  install -d -o 1654 -g 1654 -m 0700 "${MAP_ROOT}"
fi
[[ -d "${MAP_ROOT}" && "$(stat --format='%u:%g:%a' "${MAP_ROOT}")" == '1654:1654:700' ]] \
  || fail "map storage root has unexpected ownership or mode"

# Board firmware an admin can install from the browser. Root puts it there; the API only reads it.
readonly FIRMWARE_ROOT="${MAP_PARENT}/firmware"
[[ ! -L "${FIRMWARE_ROOT}" ]] || fail "firmware storage cannot be a symbolic link"
install -d -o root -g root -m 0755 "${FIRMWARE_ROOT}"

# The admin screen's settings hold the server's location: only the API account reads them.
readonly SETTINGS_ROOT="${MAP_PARENT}/settings"
[[ ! -L "${SETTINGS_ROOT}" ]] || fail "settings storage cannot be a symbolic link"
[[ -e "${SETTINGS_ROOT}" ]] || install -d -o 1654 -g 1654 -m 0700 "${SETTINGS_ROOT}"
[[ -d "${SETTINGS_ROOT}" && "$(stat --format='%u:%g:%a' "${SETTINGS_ROOT}")" == '1654:1654:700' ]] \
  || fail "settings storage has unexpected ownership or mode"

# The private key of the encrypted pages. Outside the settings, so that no backup copies it, not even one of an older release.
readonly WEB_ROOT="${MAP_PARENT}/web"
[[ ! -L "${WEB_ROOT}" ]] || fail "the encrypted pages' folder cannot be a symbolic link"
[[ -e "${WEB_ROOT}" ]] || install -d -o 1654 -g 1654 -m 0700 "${WEB_ROOT}"
[[ -d "${WEB_ROOT}" && "$(stat --format='%u:%g:%a' "${WEB_ROOT}")" == '1654:1654:700' ]] \
  || fail "the encrypted pages' folder has unexpected ownership or mode"

# The first version used database-password for the PostgreSQL bootstrap role. Copy those
# exact bytes during an in-place upgrade so the old running stack remains
# restartable until the replacement stack has passed verification.
if [[ ! -s "${DATABASE_BOOTSTRAP_PASSWORD_FILE}" ]]; then
  if [[ -s "${LEGACY_DATABASE_PASSWORD_FILE}" ]]; then
    install -m 0400 "${LEGACY_DATABASE_PASSWORD_FILE}" \
      "${DATABASE_BOOTSTRAP_PASSWORD_FILE}"
  else
    umask 077
    openssl rand -hex 32 > "${DATABASE_BOOTSTRAP_PASSWORD_FILE}"
  fi
fi
if [[ -e "${LEGACY_DATABASE_PASSWORD_FILE}" ]] \
  && ! cmp --silent "${LEGACY_DATABASE_PASSWORD_FILE}" \
    "${DATABASE_BOOTSTRAP_PASSWORD_FILE}"; then
  fail "Legacy and bootstrap database credentials do not match"
fi
if [[ ! -s "${DATABASE_MIGRATION_PASSWORD_FILE}" ]]; then
  umask 077
  openssl rand -hex 32 > "${DATABASE_MIGRATION_PASSWORD_FILE}"
fi
if [[ ! -s "${DATABASE_API_PASSWORD_FILE}" ]]; then
  umask 077
  openssl rand -hex 32 > "${DATABASE_API_PASSWORD_FILE}"
fi
if [[ ! -s "${ADMIN_TOKEN_FILE}" ]]; then
  umask 077
  openssl rand -hex 32 > "${ADMIN_TOKEN_FILE}"
fi

bootstrap_password="$(< "${DATABASE_BOOTSTRAP_PASSWORD_FILE}")"
migration_password="$(< "${DATABASE_MIGRATION_PASSWORD_FILE}")"
api_password="$(< "${DATABASE_API_PASSWORD_FILE}")"
admin_token="$(< "${ADMIN_TOKEN_FILE}")"
for generated_password in "${bootstrap_password}" "${migration_password}" "${api_password}"; do
  [[ "${generated_password}" =~ ^[0-9a-f]{64}$ ]] \
    || fail "Database credential file is not a generated 64-character hex secret"
done
[[ "${admin_token}" =~ ^[0-9a-f]{64}$ ]] \
  || fail "Administrator token file is not a generated 64-character hex secret"
[[ "${bootstrap_password}" != "${migration_password}" \
  && "${bootstrap_password}" != "${api_password}" \
  && "${migration_password}" != "${api_password}" \
  && "${admin_token}" != "${bootstrap_password}" \
  && "${admin_token}" != "${migration_password}" \
  && "${admin_token}" != "${api_password}" ]] \
  || fail "Database credentials and administrator token must be distinct"

printf 'trail-server-db:5432:trail_server:trail_server:%s\n' "${bootstrap_password}" \
  > "${DATABASE_BOOTSTRAP_PGPASS_FILE}"
printf 'trail-server-db:5432:trail_server:trail_server_migration:%s\n' "${migration_password}" \
  > "${DATABASE_MIGRATION_PGPASS_FILE}"

if [[ -e "${LEGACY_DATABASE_PGPASS_FILE}" ]] \
  && ! cmp --silent "${LEGACY_DATABASE_PGPASS_FILE}" \
    "${DATABASE_BOOTSTRAP_PGPASS_FILE}"; then
  fail "Legacy and bootstrap database pgpass files do not match"
fi

chown root:root \
  "${DATABASE_BOOTSTRAP_PASSWORD_FILE}" \
  "${DATABASE_MIGRATION_PASSWORD_FILE}" \
  "${DATABASE_BOOTSTRAP_PGPASS_FILE}" \
  "${DATABASE_MIGRATION_PGPASS_FILE}"
chmod 0400 \
  "${DATABASE_BOOTSTRAP_PASSWORD_FILE}" \
  "${DATABASE_MIGRATION_PASSWORD_FILE}" \
  "${DATABASE_BOOTSTRAP_PGPASS_FILE}" \
  "${DATABASE_MIGRATION_PGPASS_FILE}"
chown root:1654 "${DATABASE_API_PASSWORD_FILE}" "${ADMIN_TOKEN_FILE}"
chmod 0440 "${DATABASE_API_PASSWORD_FILE}" "${ADMIN_TOKEN_FILE}"
unset bootstrap_password migration_password api_password admin_token generated_password

# Fetch and build before restarting Docker so a dependency failure leaves the
# currently running application available.
app_compose pull \
  trail-server-db trail-server-db-bootstrap trail-server-migrate
app_compose build trail-server-api

install -d -m 0755 /etc/systemd/system/docker.service.d
install -m 0644 "${DOCKER_DROP_IN_SOURCE}" \
  /etc/systemd/system/docker.service.d/10-trail-server-nftables.conf
systemctl daemon-reload
systemctl restart docker
# The server's own addresses, for the certificate of its encrypted pages: known before it starts.
install -m 0755 "${REPOSITORY_ROOT}/deploy/host/files/trail-server-address" /usr/local/sbin/trail-server-address
/usr/local/sbin/trail-server-address once || printf "WARNING: this server's address was not found\n" >&2
# A power cut while a container is being replaced leaves the new one with a temporary name, and Docker would keep that
# name. The containers hold no data of their own, so the half-made one goes and is made again.
docker ps --all --filter label=com.docker.compose.project=app --format '{{.ID}} {{.Names}}' \
  | awk '$2 ~ /^[0-9a-f]+_trail-server-/ { print $1 }' | xargs --no-run-if-empty docker rm --force
app_compose up --detach

# Keep the same-origin development console synchronized with the exact
# application release being installed. Caddy serves this file directly.
install -d -m 0755 /var/www/trail-server
install -m 0644 "${CONSOLE_SOURCE}" /var/www/trail-server/index.html
# Publish the read-only offline map page beside it (decision 0014), so
# phones on the local Wi-Fi open http://<server>/map.html with no sign-in. The
# maps themselves come from the API under /api/maps/v1; an admin downloads them
# on the admin screen.
install -m 0644 "${MAP_PAGE_SOURCE}/map.html" "${MAP_PAGE_SOURCE}/map.js" "${MAP_PAGE_SOURCE}/map.css" "${MAP_PAGE_SOURCE}/bars.js" "${MAP_PAGE_SOURCE}/wall.js" /var/www/trail-server/
# An older release had an open network page. What it showed is on the admin screen now.
rm -f /var/www/trail-server/network.html /var/www/trail-server/network.js
# The admin screen. The page is public; everything it does needs the admin sign-in.
install -m 0644 "${MAP_PAGE_SOURCE}/setup.html" "${MAP_PAGE_SOURCE}/setup.js" "${MAP_PAGE_SOURCE}/admin.html" "${MAP_PAGE_SOURCE}/admin.js" "${MAP_PAGE_SOURCE}/calls.js" "${MAP_PAGE_SOURCE}/urgent.js" "${MAP_PAGE_SOURCE}/demo.html" "${MAP_PAGE_SOURCE}/demo.js" "${MAP_PAGE_SOURCE}/board.js" "${MAP_PAGE_SOURCE}/home.js" "${MAP_PAGE_SOURCE}/search.js" "${MAP_PAGE_SOURCE}/maps.js" "${MAP_PAGE_SOURCE}/gateways.js" "${MAP_PAGE_SOURCE}/firmware.js" "${MAP_PAGE_SOURCE}/admin.css" "${MAP_PAGE_SOURCE}/signin-terrain.svg" "${MAP_PAGE_SOURCE}/version.json" /var/www/trail-server/
install -d -m 0755 /var/www/trail-server/vendor
install -m 0644 "${MAP_PAGE_SOURCE}/vendor/maplibre-gl-5.0.1.js" "${MAP_PAGE_SOURCE}/vendor/maplibre-gl-5.0.1.css" \
  "${MAP_PAGE_SOURCE}/vendor/pmtiles-4.2.1.js" "${MAP_PAGE_SOURCE}/vendor/qrcode-generator-2.0.4.js" "${MAP_PAGE_SOURCE}/vendor/esptool-js-0.8.1.js" /var/www/trail-server/vendor/

# From here on it writes them again when they change.
install -m 0644 "${REPOSITORY_ROOT}/deploy/host/files/trail-server-address.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable trail-server-address.service
systemctl restart trail-server-address.service

# Makes a new admin code and shows it on the server's own screen.
install -m 0755 "${REPOSITORY_ROOT}/deploy/host/files/trail-server-new-admin-code" /usr/local/sbin/trail-server-new-admin-code

# A backup every night: the database, the settings and the kept positions and messages.
install -m 0755 "${REPOSITORY_ROOT}/deploy/host/files/trail-server-daily-backup" /usr/local/sbin/trail-server-daily-backup
install -m 0644 "${REPOSITORY_ROOT}/deploy/host/files/trail-server-daily-backup.service" \
  "${REPOSITORY_ROOT}/deploy/host/files/trail-server-daily-backup.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now trail-server-daily-backup.timer
systemctl start trail-server-daily-backup.service \
  || printf 'WARNING: the first daily backup did not work; see: journalctl -u trail-server-daily-backup\n' >&2

# Caddy is host-owned. Recheck selection and live routes after recreation.
"${SCRIPT_DIR}/verify-app.sh" "$app_profile"
