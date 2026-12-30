#!/usr/bin/env bash
# Shared by the updater and the application verifiers: checks that the host was
# set up by deploy/host.

select_app_profile() {
  local marker="$1" caddyfile="$2"
  app_profile=http
  app_schema=2

  [[ -f "$marker" && ! -L "$marker" && -r "$marker" \
    && "$(stat --format='%u:%a' "$marker")" =~ ^0:[0-7][0145][0145]$ ]] \
    || fail "host profile marker is missing or unsafe"
  [[ -f "$caddyfile" && ! -L "$caddyfile" && -r "$caddyfile" ]] \
    || fail "installed Caddyfile is missing or unsafe"
  unset TRAIL_HTTPS_PROFILE
  # Use the same root-owned host marker as verify-host.sh, never caller hints.
  # shellcheck disable=SC1090
  source "$marker"
  [[ -z "${TRAIL_HTTPS_PROFILE:-}" ]] || fail "this release has no HTTPS host profile"
  cmp --silent "${SCRIPT_DIR}/../host/files/Caddyfile" "$caddyfile" \
    || fail "installed Caddyfile disagrees with the host profile"
}

app_compose() {
  docker compose -f "${SCRIPT_DIR}/compose.yaml" "$@"
}
