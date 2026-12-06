#!/bin/bash
# Run inside the confined API unit: proves what the process can and cannot
# reach. Exit 0 only when the filesystem boundary holds.
set -uo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
bad=0
ok() { printf 'ok    %s\n' "$1"; }
no() { printf 'FAIL  %s\n' "$1"; bad=1; }

[ -d "$ROOT/apps/api" ] && ok "repo visible" || no "repo visible"
[ -r "$ROOT/scripts/up.sh" ] && ok "repo readable" || no "repo readable"
[ -d "$ROOT/data" ] && ok "data visible" || no "data visible"
if touch "$ROOT/data/.confine-probe" 2>/dev/null; then ok "data writable"; rm -f "$ROOT/data/.confine-probe"; else no "data writable"; fi
if touch "$ROOT/.confine-probe" 2>/dev/null; then no "repo read-only"; rm -f "$ROOT/.confine-probe"; else ok "repo read-only"; fi
[ -z "$(ls -A "$HOME/.ssh" 2>/dev/null)" ] && ok "~/.ssh hidden" || no "~/.ssh hidden"
[ ! -e "$ATELIER_FRP_ENV" ] && ok "frp config hidden" || no "frp config hidden"
[ -r "$MODEL_KEY_FILE" ] && ok "model key readable" || no "model key readable"
[ -r "$ROOT/secrets/admin-password" ] && ok "admin password readable" || no "admin password readable"
[ ! -e "$ROOT/secrets/exec.key" ] && ok "unneeded secret hidden" || no "unneeded secret hidden"
[ ! -S /run/docker.sock ] && [ ! -S /var/run/docker.sock ] && ok "docker.sock hidden" || no "docker.sock hidden"
[ -z "${DOCKER_HOST:-}" ] && ok "DOCKER_HOST unset" || no "DOCKER_HOST unset"
[ -w /tmp ] && ok "/tmp writable" || no "/tmp/writable"
exit "$bad"
