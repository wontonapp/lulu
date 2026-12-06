#!/bin/bash
# Simplest useful probe: the public health endpoint and free disk. Abnormal
# states go into one file; the file disappears on the next healthy run.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
. "$ROOT/scripts/local-env.sh"
ALERT_FILE=${ALERT_FILE:-$(expand_home "$ATELIER_ALERT_FILE")}
# The host disk is big and shared; a ratio here would ring forever.
DISK_MIN_FREE_GB=${DISK_MIN_FREE_GB:-100}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:3020/healthz}
mkdir -p "$(dirname "$ALERT_FILE")"

reasons=()
curl -sf -m 5 "$HEALTH_URL" >/dev/null 2>&1 || reasons+=("healthz 不通（$HEALTH_URL）")
avail_kb=$(df -Pk "$ROOT" | awk 'NR==2 {print $4}')
if [ -z "${avail_kb:-}" ]; then
  reasons+=("磁盘余量查不出来")
elif [ "$avail_kb" -lt $((DISK_MIN_FREE_GB * 1024 * 1024)) ]; then
  reasons+=("磁盘只剩 $((avail_kb / 1024 / 1024)) G（少于 ${DISK_MIN_FREE_GB} G）")
fi

if [ ${#reasons[@]} -eq 0 ]; then
  rm -f "$ALERT_FILE"
  exit 0
fi
{
  printf '%s\n' "$(date -Is)"
  for reason in "${reasons[@]}"; do printf '%s\n' "$reason"; done
} >"$ALERT_FILE.new"
mv "$ALERT_FILE.new" "$ALERT_FILE"
