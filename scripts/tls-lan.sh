#!/bin/bash
# LAN direct certificate via lego DNS-01 (the names resolve to a LAN IP, so
# HTTP-01 cannot reach them). `staging` issues into a scratch state and does
# not install. Credentials come only through --env-file.
#
# Usage: scripts/tls-lan.sh [staging]
# Env: TENCENTCLOUD_DNS_ENV overrides the DNS credential path.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
. "$ROOT/scripts/local-env.sh"
need_env ATELIER_LAN_APP_HOST ATELIER_LAN_PREVIEW_HOST

ENV_FILE=${TENCENTCLOUD_DNS_ENV:-$ATELIER_DNS_ENV}
IMAGE=goacme/lego@sha256:35bc1a435059c2404229a97485668e74c1152dd0233fbe896bfc18c3961e6392
STATE=$ROOT/data/acme-lan
SERVER_ARGS=()
if [ "${1:-}" = staging ]; then
  STATE=$ROOT/data/acme-lan-staging
  SERVER_ARGS=(--server https://acme-staging-v02.api.letsencrypt.org/directory)
fi

main() {
  [ -s "$ENV_FILE" ] || { echo "missing DNS credential file: $ENV_FILE" >&2; exit 1; }
  mkdir -p "$STATE" "$ROOT/data/tls-lan" "$ROOT/data/run"
  chmod 700 "$ROOT/data/tls-lan"
  exec 9>"$ROOT/data/run/acme-lan.lock"
  flock 9

  docker run --rm -v "$STATE:/data" --env-file "$ENV_FILE" "$IMAGE" \
    run --path /data --accept-tos "${SERVER_ARGS[@]}" --dns tencentcloud \
    -d "$ATELIER_LAN_APP_HOST" -d "$ATELIER_LAN_PREVIEW_HOST"

  if [ "$STATE" = "$ROOT/data/acme-lan" ]; then
    local crt="$STATE/certificates/$ATELIER_LAN_APP_HOST.crt"
    if [ "$(grep -c 'BEGIN CERTIFICATE' "$crt")" -ge 2 ]; then
      cat "$crt" > "$ROOT/data/tls-lan/fullchain.pem"
    else
      cat "$crt" "$STATE/certificates/$ATELIER_LAN_APP_HOST.issuer.crt" > "$ROOT/data/tls-lan/fullchain.pem"
    fi
    install -m 600 "$STATE/certificates/$ATELIER_LAN_APP_HOST.key" "$ROOT/data/tls-lan/privkey.pem"
    chmod 600 "$ROOT/data/tls-lan/fullchain.pem"
    docker exec demo-atelier-edge nginx -s reload 2>/dev/null || true
    echo "installed $ROOT/data/tls-lan/fullchain.pem"
  else
    echo "staging certificate at $STATE/certificates (not installed)"
  fi
}

main "$@"
