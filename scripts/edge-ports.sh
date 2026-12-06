#!/bin/bash
# Refuse a deploy while a process other than the current edge container already
# listens on a port the new edge config wants. up.sh passes the old edge's own
# pids, those do not count.
#   scripts/edge-ports.sh <edge conf dir> [allowed pid...]
# ss/lsof as this user cannot see the root-owned edge or docker-proxy sockets,
# so the scan runs in a container sharing the host pid namespace.
set -euo pipefail
dir=${1:?用法：edge-ports.sh <edge conf 目录> [允许的 pid…]}
shift || true
IMAGE=${EDGE_IMAGE:-nginx:1.30.2-alpine}
HERE=$(cd "$(dirname "$0")" && pwd)
allowed=" $* "
targets=$(grep -hE '^[[:space:]]*listen[[:space:]]' "$dir"/*.conf | awk '{print $2}' | sort -u || true)
[ -n "$targets" ] || { echo "在 $dir 的 conf 里找不到 listen" >&2; exit 1; }

ports=()
while IFS= read -r target; do
  ports+=("${target##*:}")
done <<<"$targets"
listeners=$(docker run --rm --network host --pid host --cap-add SYS_PTRACE \
  --security-opt apparmor=unconfined -v "$HERE/edge-ports.scan.sh:/scan.sh:ro" \
  "$IMAGE" sh /scan.sh "${ports[@]}") || {
  echo "端口检查容器起不来（$IMAGE）" >&2
  exit 1
}

conflicts=0
while IFS= read -r target; do
  [ -n "$target" ] || continue
  host=0.0.0.0
  port=$target
  case $target in
    *:*) host=${target%:*}; port=${target##*:} ;;
  esac
  host=${host#[}
  host=${host%]}
  case $port in
    '' | *[!0-9]*) echo "listen 解析不了：$target" >&2; exit 1 ;;
  esac
  bad=()
  while read -r local pid cmd; do
    [ -n "$local" ] || continue
    [ "$((16#${local##*:}))" = "$port" ] || continue
    address=${local%:*}
    # A wildcard listener clashes with any bind; a concrete one only with the
    # same address or when nginx wants the wildcard.
    if [ "$address" != 00000000 ] && [ "$address" != 00000000000000000000000000000000 ] && [ "$host" != 0.0.0.0 ] && [ "$address" != 0100007F ]; then
      continue
    fi
    [[ $allowed == *" $pid "* ]] || bad+=("$pid $cmd")
  done <<<"$listeners"
  [ ${#bad[@]} -gt 0 ] || continue
  conflicts=1
  echo "端口 $target 被占用：" >&2
  for entry in "${bad[@]}"; do
    echo "  pid ${entry%% *}  ${entry#* }" >&2
  done
done <<<"$targets"

if [ "$conflicts" = 1 ]; then
  echo "先停掉上面占用的进程或容器，再跑 scripts/up.sh" >&2
  exit 1
fi
