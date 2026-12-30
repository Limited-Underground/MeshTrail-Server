#!/usr/bin/env bash
set -Eeuo pipefail

# Exercise the updater's functions with fixtures only. Never invoke an
# installer, talk to Docker or contact a host.
readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/app-profile.sh"
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

if [[ $# == 0 ]]; then
  scratch="$(mktemp -d)"
  for scenario in http old-marker; do
    "$BASH" "$0" "$scratch" "$scenario"
  done
  for scenario in missing https other-caddyfile; do
    if "$BASH" "$0" "$scratch" "$scenario" 2>"$scratch/error"; then
      fail "accepted $scenario"
    fi
    grep -q '^FAIL:' "$scratch/error" || fail "unexpected error in $scenario"
  done
  printf 'Application update profile checks passed.\n'
  exit 0
fi

scratch="$1"
scenario="$2"
marker="$scratch/$scenario.env"
caddyfile="$scratch/Caddyfile"
printf 'TRAIL_HOST_PROFILE=debian13-v1\n' > "$marker"
cp "$SCRIPT_DIR/../host/files/Caddyfile" "$caddyfile"
case "$scenario" in
  missing) marker="$scratch/missing" ;;
  old-marker) printf 'TRAIL_HOST_PROFILE=an-earlier-name\n' > "$marker" ;; # the name is only a label
  https) echo TRAIL_HTTPS_PROFILE=lan-ip-internal-ca >> "$marker" ;;
  other-caddyfile) echo '# changed on the host' >> "$caddyfile" ;;
esac

stat() { echo 0:644; }
docker() {
  if [[ "$1" == compose ]]; then echo "$*"; return; fi
  fail "unexpected Docker call"
}

select_app_profile "$marker" "$caddyfile"
[[ "$app_profile" == http && "$app_schema" == 2 ]] || fail "default profile"
for action in pull build up ps; do
  [[ "$(app_compose "$action")" == "compose -f $SCRIPT_DIR/compose.yaml $action" ]] || fail "wrong files for $action"
done
