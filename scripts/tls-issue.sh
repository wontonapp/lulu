#!/bin/bash
# Issue the public certificate (zing/z/page) through lego DNS-01.
# The relay can be hijacked on port 80, so HTTP-01 is not used at all.
# `staging` writes into a scratch state and does not install the pair.
#
# Usage: scripts/tls-issue.sh [staging]
# Env: TENCENTCLOUD_DNS_ENV overrides the DNS credential path.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
. "$ROOT/scripts/local-env.sh"
need_env ATELIER_APP_HOST ATELIER_APP_SHORT_HOST ATELIER_PREVIEW_HOST
if [ -n "${ATELIER_PUBLIC_CERT:-}" ] || [ -n "${ATELIER_PUBLIC_CERT_KEY:-}" ]; then
  if [ -z "${ATELIER_PUBLIC_CERT:-}" ] || [ -z "${ATELIER_PUBLIC_CERT_KEY:-}" ]; then
    echo "公网静态证书要同时配 ATELIER_PUBLIC_CERT 和 ATELIER_PUBLIC_CERT_KEY" >&2
    exit 1
  fi
  echo "用静态公网证书 $ATELIER_PUBLIC_CERT；不跑 DNS-01 续期"
  exit 0
fi

ENV_FILE=${TENCENTCLOUD_DNS_ENV:-$ATELIER_DNS_ENV}
IMAGE=goacme/lego@sha256:35bc1a435059c2404229a97485668e74c1152dd0233fbe896bfc18c3961e6392
FIRST_DOMAIN=$ATELIER_APP_HOST
STATE=$ROOT/data/acme
SERVER_ARGS=()
if [ "${1:-}" = staging ]; then
  STATE=$ROOT/data/acme-staging
  SERVER_ARGS=(--server https://acme-staging-v02.api.letsencrypt.org/directory)
fi

main() {
  [ -s "$ENV_FILE" ] || { echo "missing DNS credential file: $ENV_FILE" >&2; exit 1; }
  mkdir -p "$STATE" "$ROOT/data/tls" "$ROOT/data/run"
  chmod 700 "$ROOT/data/tls"
  exec 9>"$ROOT/data/run/acme.lock"
  flock 9

  docker run --rm -v "$STATE:/data" --env-file "$ENV_FILE" "$IMAGE" \
    run --path /data --accept-tos "${SERVER_ARGS[@]}" --dns tencentcloud \
    -d "$ATELIER_APP_HOST" -d "$ATELIER_APP_SHORT_HOST" -d "$ATELIER_PREVIEW_HOST"

  if [ "$STATE" = "$ROOT/data/acme" ]; then
    local crt="$STATE/certificates/$FIRST_DOMAIN.crt"
    if [ "$(grep -c 'BEGIN CERTIFICATE' "$crt")" -ge 2 ]; then
      cat "$crt" > "$ROOT/data/tls/fullchain.pem"
    else
      cat "$crt" "$STATE/certificates/$FIRST_DOMAIN.issuer.crt" > "$ROOT/data/tls/fullchain.pem"
    fi
    install -m 600 "$STATE/certificates/$FIRST_DOMAIN.key" "$ROOT/data/tls/privkey.pem"
    chmod 600 "$ROOT/data/tls/fullchain.pem"
    docker exec demo-atelier-edge nginx -s reload 2>/dev/null || true
    echo "installed $ROOT/data/tls/fullchain.pem"
  else
    echo "staging certificate at $STATE/certificates (not installed)"
  fi
}

main "$@"
