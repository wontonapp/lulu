#!/bin/bash
# Runs frpc from the rendered deploy copy. TLS is always on. With ATELIER_FRP_CA
# the frps chain is verified against that CA; without it frp keeps the bytes
# encrypted but skips server certificate verification.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
. "$ROOT/scripts/local-env.sh"

ATELIER_DEPLOY=${ATELIER_DEPLOY:-$ROOT/data/deploy}
FRP_ENV=$(expand_home "$ATELIER_FRP_ENV")
FRP_CA=$(expand_home "${ATELIER_FRP_CA:-}")
FRP_CA_WANTED=$(sed -n 's/^FRP_CA=//p' "$FRP_ENV" | tail -1)
if [ "$FRP_CA_WANTED" = 1 ] && [ ! -s "$FRP_CA" ]; then
  echo "frp.env 设了 FRP_CA=1，但 ATELIER_FRP_CA 没指向文件：$FRP_CA" >&2
  exit 1
fi
# A stale container would otherwise make docker run fail on the name.
docker rm -f demo-atelier-frpc >/dev/null 2>&1 || true
args=(
  docker run --rm --name demo-atelier-frpc --network host
  --log-opt max-size=20m --log-opt max-file=3
  --env-file "$FRP_ENV"
  -v "$ATELIER_DEPLOY/frp/frpc.toml:/etc/frp/frpc.toml:ro"
)
if [ -s "$FRP_CA" ] && [ "$FRP_CA_WANTED" != 0 ]; then
  args+=(-e FRP_CA=1 -v "$FRP_CA:/etc/frp/frps-ca.pem:ro")
else
  args+=(-e FRP_CA=0)
fi
exec "${args[@]}" fatedier/frpc@sha256:c447f0c3572a02bd3da5677f249db3b62cb02d7367d1d5bb420678ce092d65c8 -c /etc/frp/frpc.toml
