#!/usr/bin/env bash
set -Eeuo pipefail
# Update an installed Trail Server host to one release archive, then reboot.
# Built by tools/New-HostUpdatePackage.ps1, which also writes SHA256SUMS.
# Run as: sudo bash /tmp/<package>/update-release.sh
# Stops at the first failure. Reboots only when every check passes.
#
# Two rules that an earlier update taught, enforced here:
# - The archive must have Unix line endings (checked below), or the Caddyfile
#   comparison in app-profile.sh fails.
# - The pre-update backup uses the RUNNING release's backup script, whose
#   verifier matches the live app. A newer verifier can expect state that only
#   the newer installer creates.

readonly DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly COMMIT="$(tr -d '[:space:]' < "${DIR}/COMMIT")"
readonly ARCHIVE="${DIR}/trail-server-${COMMIT}.tar.gz"
readonly STAMP="$(date +%Y%m%d-%H%M%S)"
readonly HOSTBACKUP="/var/backups/trail-server/host-files-${STAMP}"
readonly KIOSK_FILES=(/usr/local/libexec/trail-server-kiosk /usr/local/sbin/trail-server-kiosk-capture /var/www/trail-server/index.html)

[[ ${EUID} -eq 0 ]] || { echo 'Run with sudo.'; exit 1; }
[[ "${COMMIT}" =~ ^[0-9a-f]{12}$ ]] || { echo 'COMMIT must be a 12-character commit id.'; exit 1; }
# The steps to undo that earlier runs of this update kept, oldest first.
kept_notes() { find /var/backups/trail-server -maxdepth 2 -path "*/host-files-*/undo-${COMMIT}.txt" ! -path "${HOSTBACKUP}/*" 2>/dev/null | sort; }
undo_notes() {
  local kept; kept="$(kept_notes || true)"
  if [[ ! -d "${HOSTBACKUP}" && "${resumed:-}" != yes ]]; then
    echo 'This run changed nothing on the server.'
    [[ -z "${kept}" ]] || printf 'An earlier run did. Its steps to undo, oldest first:\n%s\n' "${kept}"
    return 0
  fi
  echo
  if [[ "${resumed:-}" == yes ]]; then
    # Kept by the run that began this update, also when the power went before it could print them.
    if [[ -z "${kept}" ]]; then echo 'To undo: use the notes that the first run printed.'; return 0; fi
    cat "$(tail -n 1 <<< "${kept}")"
    [[ "${kept}" != *$'\n'* ]] || printf 'There were more runs. The kiosk files to go back to are in the oldest one of this update:\n%s\n' "${kept}"
    return 0
  fi
  echo "Undo the application: cd ${running} && sudo ./deploy/app/install-app.sh"
  echo "  A release from before 2026-12-26 ignores 'Only admins see positions': everyone on the Wi-Fi sees them and the messages again."
  echo "  A release from before 1.2.0 has no encrypted pages: signing in works without encryption again, also if you had switched that off."
  echo "  After you update again, look at Server > Access: signing in without encryption can be on again."
  echo "  The certificate stays on the server for later. Devices that were set up need nothing new when you update again."
  echo "  A release from before 2026-12-29 has no secure link: Gateways with a certificate cannot connect, and the plain link takes their names from anyone."
  [[ "${retried:-}" != yes ]] || echo 'An earlier attempt stopped. If its notes named kiosk files, use those: they are the older ones.'
  if [[ ! -e "${running}/server/TrailServer.Api/wwwroot/setup.html" ]]; then
    echo 'Remove the setup page, which that release does not have: sudo rm -f /var/www/trail-server/setup.html /var/www/trail-server/setup.js'
  fi
  [[ ! -e "${HOSTBACKUP}/trail-server-kiosk" ]] || echo "Undo the kiosk files: sudo cp -a ${HOSTBACKUP}/trail-server-kiosk /usr/local/libexec/; sudo cp -a ${HOSTBACKUP}/trail-server-kiosk-capture /usr/local/sbin/; sudo cp -a ${HOSTBACKUP}/index.html /var/www/trail-server/"
  if [[ -e "${HOSTBACKUP}/nftables.conf" ]] && ! grep -Fq '{ 22, 80, 443, 8443 }' "${HOSTBACKUP}/nftables.conf"; then
    local close='trail-server-web-tls.socket'
    grep -Fq '8443' "${HOSTBACKUP}/nftables.conf" || close+=' trail-server-gateway-tls.socket'
    echo "Close the ports this opened: sudo systemctl disable --now ${close}; sudo cp -a ${HOSTBACKUP}/nftables.conf /etc/nftables.conf; sudo nft --file /etc/nftables.conf"
  fi
}
trap 'undo_notes; echo "RESULT: STOPPED at line ${LINENO}. Nothing after this step ran. You can run this again; when the new release is already running it goes on from step 6."' ERR

echo '== 1. Check the package arrived intact'
(cd -- "${DIR}" && sha256sum --check --strict SHA256SUMS)

echo '== 2. Current state (read only)'
# By its label, not its name: a power cut while it is being replaced can leave it with a temporary name.
api_id="$(docker ps --all --latest --quiet --filter label=com.docker.compose.service=trail-server-api)"
[[ -n "${api_id}" ]] || { echo "The application is not there. In the folder of the release you had, run: sudo ./deploy/app/install-app.sh. Then run this again."; false; }
api_dir="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "${api_id}")"
running="${api_dir%/deploy/app}"
[[ "${api_dir}" == /*/*/deploy/app && -d "${running}" ]] \
  || { echo "Cannot tell which release is running (${api_dir:-none})."; false; }
# New releases go beside the running one and belong to the same user.
readonly RELEASES="$(dirname -- "${running}")"
readonly OWNER="$(stat --format='%U:%G' "${running}")"
readonly RELEASE="${RELEASES}/main-${COMMIT}"
echo "Running release: ${running}"
# An earlier run got as far as the application; that and what comes after it can be done again.
resumed=no
if [[ "${running}" == "${RELEASE}" ]]; then resumed=yes; echo "${COMMIT} is already the running release. Going on with step 6."; fi
# Looked at before anything changes: step 7 changes this one line of the firewall and nothing else.
grep -Eq 'tcp dport \{ 22, 80(, 8443|, 443, 8443)? \}' /etc/nftables.conf \
  || { echo 'The line with the open ports in /etc/nftables.conf is not the usual one. Set it to { 22, 80 }, { 22, 80, 8443 } or { 22, 80, 443, 8443 } first.'; false; }
if [[ "${resumed}" == no && -d "${RELEASE}" ]]; then
  retried=yes
  # A stopped earlier attempt; never installed because it is not running. Kept, not deleted.
  mv -- "${RELEASE}" "${RELEASES}/.unused-main-${COMMIT}-${STAMP}"
  echo "Moved an unused earlier unpack to ${RELEASES}/.unused-main-${COMMIT}-${STAMP}"
fi
grep -E '^TRAIL_[A-Z_]*PROFILE=' /etc/trail-server/host-profile.env || true
docker ps --format '{{.Names}} {{.Status}}' || true
curl --silent --max-time 5 http://127.0.0.1/api/health | head -c 400 || true; echo

if [[ "${resumed}" == no ]]; then
echo '== 3. Unpack the new release'
install -d -o "${OWNER%:*}" -g "${OWNER#*:}" -m 0755 "${RELEASE}"
tar -xzf "${ARCHIVE}" -C "${RELEASE}"
chown -R "${OWNER}" "${RELEASE}"
if grep -rlI --exclude='*.ps1' $'\r' "${RELEASE}/deploy" > /dev/null; then
  echo 'The archive has Windows line endings under deploy/ (Windows .ps1 files excepted). Rebuild the package.'; false
fi
bash -n "${RELEASE}/deploy/app/install-app.sh" "${RELEASE}/deploy/app/app-profile.sh" \
  "${RELEASE}/deploy/host/verify-host.sh" "${RELEASE}/deploy/host/files/trail-server-kiosk" \
  "${RELEASE}/deploy/host/files/trail-server-kiosk-capture"
# The new installer must accept the live host profile and Caddyfile (read only).
(
  SCRIPT_DIR="${RELEASE}/deploy/app"
  fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
  # shellcheck source=../app/app-profile.sh
  source "${SCRIPT_DIR}/app-profile.sh"
  select_app_profile /etc/trail-server/host-profile.env /etc/caddy/Caddyfile
  echo "New release accepts the live host profile (${app_profile})"
)
sync --file-system "${RELEASE}" # whole on the disk before anything runs from it
echo "Unpacked to ${RELEASE}"

echo '== 4. Verified database backup with the running release (the API pauses briefly)'
running_backup="${running}/deploy/app/backup-database.sh"
[[ -r "${running_backup}" ]] || { echo "No backup script in the running release ${running}"; false; }
bash "${running_backup}"

echo '== 5. Save and update the kiosk and host page files'
install -d -m 0700 "${HOSTBACKUP}"
cp -a "${KIOSK_FILES[@]}" /etc/nftables.conf "${HOSTBACKUP}/"
undo_notes > "${HOSTBACKUP}/undo-${COMMIT}.txt"
sync "${HOSTBACKUP}/undo-${COMMIT}.txt"
install -m 0755 "${RELEASE}/deploy/host/files/trail-server-kiosk" /usr/local/libexec/trail-server-kiosk
install -m 0755 "${RELEASE}/deploy/host/files/trail-server-kiosk-capture" /usr/local/sbin/trail-server-kiosk-capture
install -m 0644 "${RELEASE}/deploy/host/files/index.html" /var/www/trail-server/index.html
sha256sum "${KIOSK_FILES[@]}"
echo "Old kiosk files and the steps to undo saved in ${HOSTBACKUP}"
fi

echo '== 6. Update the server application (builds, restarts, then verifies itself)'
(cd -- "${RELEASE}" && ./deploy/app/install-app.sh)

echo '== 7. Open port 443 for the encrypted pages and 8443 for the secure link of the Gateways (the firewall keeps them to the local network)'
if [[ ! -e "${HOSTBACKUP}/nftables.conf" ]]; then install -d -m 0700 "${HOSTBACKUP}"; cp -a /etc/nftables.conf "${HOSTBACKUP}/"; fi
if ! grep -Fq 'tcp dport { 22, 80, 443, 8443 }' /etc/nftables.conf; then
  # Changed in place: whatever else was set in it stays.
  cp -a /etc/nftables.conf /etc/nftables.conf.new # its owner and mode
  sed -E 's/tcp dport \{ 22, 80(, 8443)? \}/tcp dport { 22, 80, 443, 8443 }/' "${HOSTBACKUP}/nftables.conf" > /etc/nftables.conf.new
  grep -Fq 'tcp dport { 22, 80, 443, 8443 }' /etc/nftables.conf.new || { echo 'The firewall file is not as expected; the ports were not opened.'; false; }
  nft --check --file /etc/nftables.conf.new
  sync /etc/nftables.conf.new
  mv -f /etc/nftables.conf.new /etc/nftables.conf # the old file or the new one, also after a power cut
fi
# Always, in case an earlier run stopped just before it. Replaces our own table in one step; the rules of Docker are not touched.
nft --file /etc/nftables.conf
install -m 0644 "${RELEASE}/deploy/host/files/trail-server-gateway-tls.socket" "${RELEASE}/deploy/host/files/trail-server-gateway-tls.service" \
  "${RELEASE}/deploy/host/files/trail-server-web-tls.socket" "${RELEASE}/deploy/host/files/trail-server-web-tls.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now trail-server-gateway-tls.socket trail-server-web-tls.socket
[[ "$(curl --insecure --silent --max-time 10 --output /dev/null --write-out '%{http_code}' https://127.0.0.1:8443/)" == '404' ]] \
  || echo 'WARNING: the secure link does not answer on port 8443. The Gateways page says why. Everything else goes on.'
[[ "$(curl --insecure --silent --max-time 10 --output /dev/null --write-out '%{http_code}' https://127.0.0.1/map.html)" == '200' ]] \
  || echo 'WARNING: the encrypted pages do not answer on port 443. Server > Access on the admin screen says why. Everything else goes on.'

echo '== 8. Host verifier'
bash "${RELEASE}/deploy/host/verify-host.sh"

trap - ERR
undo_notes
echo "RESULT: UPDATED AND VERIFIED to ${COMMIT}. Rebooting in 15 seconds so the new kiosk launcher starts (Ctrl+C to skip)."
sleep 15
systemctl reboot
