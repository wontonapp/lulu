#!/bin/bash
# List zone records through the DNSPod API 3.0 (official Tencent SDK in a
# throwaway container), or add zing/z A records when the entry ends up on a
# fixed address. DNS-01 issuance itself only needs the TXT records lego writes.
# Usage: scripts/tls-dns.sh list | add
# Env: TENCENTCLOUD_DNS_ENV overrides the credential path in deploy/local.env.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
. "$ROOT/scripts/local-env.sh"
need_env ATELIER_DOMAIN ATELIER_APP_HOST ATELIER_APP_SHORT_HOST ATELIER_HOST_IP

ENV_FILE=${TENCENTCLOUD_DNS_ENV:-$ATELIER_DNS_ENV}

main() {
  local action=${1:-list}
  [ -s "$ENV_FILE" ] || { echo "missing credential file: $ENV_FILE" >&2; exit 1; }
  docker run --rm \
    --env-file "$ENV_FILE" -e DNS_DOMAIN="$ATELIER_DOMAIN" -e DNS_TARGET="$ATELIER_HOST_IP" \
    -e DNS_APP_HOST="$ATELIER_APP_HOST" -e DNS_SHORT_HOST="$ATELIER_APP_SHORT_HOST" \
    -v "$ROOT/scripts/dns-record.py:/dns-record.py:ro" \
    python:3.12-slim \
    sh -c "pip install -q tencentcloud-sdk-python-dnspod && python /dns-record.py $action"
}

main "$@"
