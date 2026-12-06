#!/bin/bash
# Behaviour check for the sandbox egress boundary. Needs the stack up: it runs
# throwaway containers on the internal sandbox network. Exit 0 only when the
# proxy lets the internet through and refuses every way back into this box.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
. "$ROOT/scripts/local-env.sh"
need_env ATELIER_HOST_IP ATELIER_APP_HOST ATELIER_LAN_PREVIEW_HOST ATELIER_DOCKER_BRIDGE
NET=demo-atelier-sandbox-internal
PROXY=http://172.30.0.2:3128
IMG=curlimages/curl:8.23.0
bad=0
check() {
  local label=$1 want=$2; shift 2
  local got
  got=$(docker run --rm --network "$NET" "$IMG" -s -o /dev/null -m 15 -w '%{http_code}' "$@" 2>/dev/null)
  if [ "$got" = "$want" ]; then printf 'ok    %-28s %s\n' "$label" "$got"; else printf 'FAIL  %-28s want %s got %s\n' "$label" "$want" "$got"; bad=1; fi
}
# CONNECT refusals report 000; read the proxy's status line instead.
check_tunnel() {
  local label=$1 want=$2; shift 2
  local out
  out=$(docker run --rm --network "$NET" "$IMG" -sv -o /dev/null -m 15 "$@" 2>&1)
  if grep -q "CONNECT tunnel failed, response $want" <<<"$out"; then printf 'ok    %-28s CONNECT %s\n' "$label" "$want"; else printf 'FAIL  %-28s want CONNECT %s\n' "$label" "$want"; bad=1; fi
}
# CURL_CA_BUNDLE is unset in the image; example.com is trusted there.
check "proxy: internet" 200 -x "$PROXY" https://example.com/
check "proxy: box preview entry" 200 -x "$PROXY" http://$ATELIER_HOST_IP:3020/healthz
check "proxy: searxng on host" 403 -x "$PROXY" http://$ATELIER_DOCKER_BRIDGE:3023/
check "proxy: host loopback" 403 -x "$PROXY" http://127.0.0.1:3022/healthz
check "proxy: metadata" 403 -x "$PROXY" http://169.254.169.254/
check_tunnel "proxy: app host" 403 -x "$PROXY" "https://$ATELIER_APP_HOST/"
check_tunnel "proxy: lan preview" 403 -x "$PROXY" "https://$ATELIER_LAN_PREVIEW_HOST/"
check "direct: internet blocked" 000 https://example.com/
check "direct: office host blocked" 000 http://$ATELIER_HOST_IP:3020/healthz
check "direct: preview host reachable" 404 http://172.30.0.1:3024/__health
exit "$bad"
