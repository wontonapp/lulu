#!/bin/bash
# up.sh's docker-socket guard: the generated API and preview units must not
# return to docker.sock/DOCKER_HOST. Runs with a throwaway HOME.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
mkdir -p "$out/.config/systemd/user"
HOME="$out" bash -c "source <(sed -n '/^assert_confined_units()/,/^}/p' '$ROOT/scripts/up.sh'); assert_confined_units" 2>/dev/null
write() {
  printf '[Service]\nExecStart=/usr/bin/node x.js %s\n' "$2" > "$out/.config/systemd/user/$1.service"
}
run() { HOME="$out" bash -c "source <(sed -n '/^assert_confined_units()/,/^}/p' '$ROOT/scripts/up.sh'); assert_confined_units" >/dev/null 2>&1; }
write demo-atelier-api "--bind /var/run/docker.sock /run/docker.sock"
write demo-atelier-preview ""
run && { echo 'FAIL: socket bind passed'; exit 1; } || echo 'ok    socket bind rejected'
write demo-atelier-api ""
printf '[Service]\nEnvironment=DOCKER_HOST=unix:///run/docker.sock\n' > "$out/.config/systemd/user/demo-atelier-preview.service"
run && { echo 'FAIL: DOCKER_HOST passed'; exit 1; } || echo 'ok    DOCKER_HOST rejected'
write demo-atelier-preview ""
run && echo 'ok    clean units pass' || { echo 'FAIL: clean units rejected'; exit 1; }
