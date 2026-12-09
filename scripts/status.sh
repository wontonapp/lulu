#!/bin/bash
# Health and runtime overview. Exit 1 when a required piece is down.
set -uo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
bad=0

check() {
  local label=$1 url=$2
  local code
  code=$(curl -s --noproxy '*' -o /dev/null -m 3 -w '%{http_code}' "$url" 2>/dev/null)
  if [ "$code" = 200 ]; then
    printf 'ok    %-24s %s\n' "$label" "$url"
  else
    printf 'FAIL  %-24s %s (%s)\n' "$label" "$url" "${code:-no answer}"
    bad=1
  fi
}
check_slow() {
  local code
  code=$(curl -s --noproxy '*' -o /dev/null -m 25 -w '%{http_code}' "$2" 2>/dev/null)
  if [ "$code" = 200 ]; then printf 'ok    %-24s %s\n' "$1" "$2"; else printf 'FAIL  %-24s %s (%s)\n' "$1" "$2" "${code:-no answer}"; bad=1; fi
}

check "edge + api"   http://127.0.0.1:3020/healthz
check "api direct"   http://127.0.0.1:3026/healthz
check "preview gate" http://127.0.0.1:3024/__health
check_slow "searxng" 'http://127.0.0.1:3023/search?q=ping&format=json'
check "office convert" http://10.203.0.2:3000/health
check "sandboxd"     http://127.0.0.1:3022/healthz
check "GPU clip"     http://127.0.0.1:17860/api/health
check "GPU image"    http://127.0.0.1:18190/health

if docker ps --filter name=demo-atelier-egress --format '{{.Names}}' 2>/dev/null | grep -qx demo-atelier-egress; then
  echo "ok    sandbox egress"
else
  echo "FAIL  sandbox egress       container demo-atelier-egress"
  bad=1
fi

used=$(df -Pk "$ROOT" | awk 'NR==2 {gsub(/%/, "", $5); print $5}')
if [ "${used:-100}" -lt 85 ]; then
  echo "ok    disk                 ${used}% used"
else
  echo "FAIL  disk                 ${used}% used"
  bad=1
fi

echo
for unit in demo-atelier-api demo-atelier-preview demo-atelier-sandboxd demo-atelier-lan-dns demo-atelier-h3-tunnel demo-atelier-frpc demo-atelier-acme-renew.timer; do
  printf '%-28s %s\n' "$unit" "$(systemctl --user is-active "$unit" 2>/dev/null || true)"
done
echo
docker ps --filter name=demo-atelier- --format 'container {{.Names}} {{.Status}}'
echo
free -g | awk 'NR<=2'
uptime
echo
echo "accounts: $ROOT/secrets/accounts.txt"
[ -e secrets/accounts.txt ] || { echo "accounts file missing"; bad=1; }
exit "$bad"
