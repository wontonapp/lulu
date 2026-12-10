#!/bin/sh
# The one source of egress-proxy flags and ports. `up.sh`, the systemd units
# and the tests all read this. `user` is strict: global unicast only. `platform`
# allows exactly the configured upstream and the image node image forward.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
mode=${1:?user|platform}
what=${2:-args}
bind=${MAGPIE_EGRESS_BIND:-172.17.0.1}
case $mode in
  user) port=3439 ;;
  platform) port=3440 ;;
  *) echo "mode must be user or platform" >&2; exit 2 ;;
esac
if [ "$what" = port ]; then echo "$port"; exit 0; fi
[ "$what" = url ] && { echo "http://$bind:$port"; exit 0; }

printf '%s\n' --listen-ip "$bind" --listen-port "$port"
case $mode in
  user) ;;
  platform)
    [ -n "${MAGPIE_UPSTREAM_URL:-}" ] || . "$here/magpie.env"
    case $MAGPIE_UPSTREAM_URL in https://*) fallback=443 ;; *) fallback=80 ;; esac
    rest=${MAGPIE_UPSTREAM_URL#*://}
    hostport=${rest%%/*}
    host=${hostport%:*}
    up_port=${hostport##*:}
    [ "$up_port" != "$hostport" ] || up_port=$fallback
    ip=$(getent ahostsv4 "$host" | awk 'NR == 1 { print $1 }')
    [ -n "$ip" ] || { echo "cannot resolve upstream $host" >&2; exit 1; }
    printf '%s\n' --allow-address "$ip:$up_port" --allow-address "$bind:18190" --allow-self-connections
    ;;
esac
printf '%s\n' --additional-error-message-on-deny 地址不允许
