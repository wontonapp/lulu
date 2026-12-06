#!/bin/bash
# Stop the API and wait until systemd has drained it. `stop` suppresses
# Restart=always (a bare SIGTERM does not) and honours the unit's
# TimeoutStopSec, so the caller can go on only once the old process is gone.
set -euo pipefail
unit=${1:-demo-atelier-api}
API_PORT=${API_PORT:-3026}
DRAIN_TIMEOUT_MS=${DRAIN_TIMEOUT_MS:-600000}

systemctl --user is-active --quiet "$unit" || exit 0
systemctl --user stop "$unit" &
stop_pid=$!
trap 'kill "$stop_pid" 2>/dev/null || true' INT TERM
started=$(date +%s)
while kill -0 "$stop_pid" 2>/dev/null; do
  waited=$(( $(date +%s) - started ))
  if [ $((waited * 1000)) -ge $((DRAIN_TIMEOUT_MS + 30000)) ]; then
    echo "drain timed out after ${waited}s; sending SIGKILL"
    systemctl --user kill --signal=SIGKILL "$unit"
    break
  fi
  if [ $((waited % 5)) -eq 0 ]; then
    body=$(curl -sf -m 2 "http://127.0.0.1:$API_PORT/healthz" || true)
    running=$(printf '%s' "$body" | grep -o '"running":[0-9]*' | cut -d: -f2 || true)
    if [ -n "$running" ]; then
      echo "  还在等 $running 个任务（已等 ${waited}s）"
    else
      echo "  等 API 退出（已等 ${waited}s）"
    fi
  fi
  sleep 2
done
trap - INT TERM
wait "$stop_pid"
if systemctl --user is-active --quiet "$unit"; then
  echo "API 还在跑（systemctl stop 返回了但单元仍是 active）" >&2
  exit 1
fi
echo "API stopped"
