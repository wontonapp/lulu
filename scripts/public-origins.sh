#!/bin/bash
# Public port defaults and origins for up.sh. The renderer keeps the same
# defaults; ops-scripts.test.sh compares both outputs.
public_origins() {
  PUBLIC_PORT=${ATELIER_FRP_REMOTE_PORT:-8888}
  PREVIEW_PUBLIC_PORT=${ATELIER_FRP_PREVIEW_REMOTE_PORT:-8889}
  local pair key value
  for pair in "ATELIER_FRP_REMOTE_PORT:$PUBLIC_PORT" "ATELIER_FRP_PREVIEW_REMOTE_PORT:$PREVIEW_PUBLIC_PORT"; do
    key=${pair%%:*} value=${pair#*:}
    case "$value" in ''|*[!0-9]*) echo "$key 不是端口：$value" >&2; return 1 ;; esac
    [ "$value" -ge 1 ] && [ "$value" -le 65535 ] || { echo "$key 不是端口：$value" >&2; return 1; }
  done
  [ "$PUBLIC_PORT" != "$PREVIEW_PUBLIC_PORT" ] || { echo "主站和预览的公网端口不能相同" >&2; return 1; }
  [ "$PUBLIC_PORT" = 443 ] && PUBLIC_PORT_SUFFIX= || PUBLIC_PORT_SUFFIX=:$PUBLIC_PORT
  [ "$PREVIEW_PUBLIC_PORT" = 443 ] && PREVIEW_PORT_SUFFIX= || PREVIEW_PORT_SUFFIX=:$PREVIEW_PUBLIC_PORT
  printf 'APP_PUBLIC_ORIGIN=https://%s%s\n' "$ATELIER_APP_HOST" "$PUBLIC_PORT_SUFFIX"
  printf 'PREVIEW_PUBLIC_ORIGIN=https://%s%s\n' "$ATELIER_PREVIEW_HOST" "$PREVIEW_PORT_SUFFIX"
  printf 'PUBLIC_PORT_SUFFIX=%s\n' "$PUBLIC_PORT_SUFFIX"
  printf 'PREVIEW_PORT_SUFFIX=%s\n' "$PREVIEW_PORT_SUFFIX"
}
