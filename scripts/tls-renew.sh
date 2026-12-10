#!/bin/bash
# Daily certificate renewal. The timer only exists in public mode; running it
# in local mode prints why it does nothing. DNS-01 only, via the DNSPod
# credential file. Renews when fewer than 30 days remain, reinstalls into
# data/tls and reloads the edge; a failed renewal leaves the current pair.
#
# Env: TENCENTCLOUD_DNS_ENV overrides the credential path in deploy/local.env.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
PUBLIC_ENABLED_ENV=${PUBLIC_ENABLED-}
. "$ROOT/scripts/local-env.sh"
. "$ROOT/scripts/public-enabled.sh"
need_env ATELIER_APP_HOST ATELIER_APP_SHORT_HOST ATELIER_PREVIEW_HOST

PUBLIC=$(resolve_public_enabled "$(read_public_enabled "${ATELIER_LOCAL_ENV:-$ROOT/deploy/local.env}")" "$PUBLIC_ENABLED_ENV") || exit 1
ENV_FILE=${TENCENTCLOUD_DNS_ENV:-$ATELIER_DNS_ENV}
IMAGE=goacme/lego@sha256:35bc1a435059c2404229a97485668e74c1152dd0233fbe896bfc18c3961e6392
FIRST_DOMAIN=$ATELIER_APP_HOST
STATE=$ROOT/data/acme

main() {
  if [ "${PUBLIC:-0}" != 1 ]; then
    echo "公网开关是关的（deploy/local.env PUBLIC_ENABLED=0），不续公网证书"
    exit 0
  fi
  if [ -n "${ATELIER_PUBLIC_CERT:-}" ] || [ -n "${ATELIER_PUBLIC_CERT_KEY:-}" ]; then
    if [ -z "${ATELIER_PUBLIC_CERT:-}" ] || [ -z "${ATELIER_PUBLIC_CERT_KEY:-}" ]; then
      echo "公网静态证书要同时配 ATELIER_PUBLIC_CERT 和 ATELIER_PUBLIC_CERT_KEY" >&2
      exit 1
    fi
    echo "用静态公网证书 $ATELIER_PUBLIC_CERT；不跑 DNS-01 续期"
  else
    [ -s "$ENV_FILE" ] || {
      echo "公网模式开着，但缺 DNS-01 凭据文件 $ENV_FILE（两行 TENCENTCLOUD_SECRET_ID/KEY）；证书到期后 https 入口会失效。放好文件后重跑 scripts/tls-renew.sh。" >&2
      exit 1
    }
    [ -s "$STATE/certificates/$FIRST_DOMAIN.crt" ] || {
      echo "data/acme 里还没有签发记录；先跑 scripts/tls-issue.sh 签一次" >&2
      exit 1
    }
    mkdir -p "$ROOT/data/run"
    exec 9>"$ROOT/data/run/acme.lock"
    flock 9

    local challenge=(--dns tencentcloud)
    local mounts=(-v "$STATE:/data")
    local envs=(--env-file "$ENV_FILE")

    docker run --rm \
      "${mounts[@]}" \
      "${envs[@]}" \
      "$IMAGE" \
      run --path /data --accept-tos --renew-days 30 \
      "${challenge[@]}" \
      -d "$ATELIER_APP_HOST" -d "$ATELIER_APP_SHORT_HOST" -d "$ATELIER_PREVIEW_HOST"

    local crt="$STATE/certificates/$FIRST_DOMAIN.crt"
    if [ "$(grep -c 'BEGIN CERTIFICATE' "$crt")" -ge 2 ]; then
      cat "$crt" > "$ROOT/data/tls/fullchain.pem"
    else
      cat "$crt" "$STATE/certificates/$FIRST_DOMAIN.issuer.crt" > "$ROOT/data/tls/fullchain.pem"
    fi
    install -m 600 "$STATE/certificates/$FIRST_DOMAIN.key" "$ROOT/data/tls/privkey.pem"
    chmod 600 "$ROOT/data/tls/fullchain.pem"
    docker exec demo-atelier-edge nginx -s reload 2>/dev/null || true
  fi

  # LAN direct pair goes through DNS-01 and only when a credential file exists.
  if [ -s "$ENV_FILE" ] && [ -s "$ROOT/data/tls-lan/fullchain.pem" ]; then
    "$ROOT/scripts/tls-lan.sh" >>"$ROOT/data/logs/tls-lan.log" 2>&1 || echo "LAN certificate renewal failed; keeping the old pair" >&2
  fi
}

main "$@"
