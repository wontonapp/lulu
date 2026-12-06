#!/usr/bin/env bash
# The gateway 噜噜 reaches every model through. One container, own volume, loopback only.
# Re-running recreates it on the tag in magpie.env (the upgrade); the volume stays.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
[ -f "$here/magpie.env" ] || { echo "缺 $here/magpie.env；先 cp magpie.env.example magpie.env 并填好" >&2; exit 1; }
# shellcheck source=magpie.env
. "$here/magpie.env"

CONTAINER=${MAGPIE_CONTAINER:-zing-magpie}
VOLUME=${MAGPIE_VOLUME:-zing-magpie-config}
PORT=${MAGPIE_PORT:-3437}
TAG=${MAGPIE_TAG:?magpie.env has no MAGPIE_TAG}
IMAGE="ghcr.io/yetone/magpie:$TAG"

case $CONTAINER in
  zing-magpie | zing-magpie-*) ;;
  *) echo "container name must start with zing-magpie: $CONTAINER" >&2; exit 2 ;;
esac

command -v docker >/dev/null || { echo "no docker" >&2; exit 2; }

exists=$(docker ps -a --filter "name=^${CONTAINER}$" --format '{{.Names}}')

if ss -ltn | grep -q ":$PORT "; then
  running=$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || true)
  if [ "$running" != true ]; then
    echo "port $PORT is taken by something else:" >&2
    ss -ltnp | grep ":$PORT " >&2 || true
    exit 1
  fi
fi

docker volume inspect "$VOLUME" >/dev/null 2>&1 || docker volume create "$VOLUME" >/dev/null

if [ -n "$exists" ]; then
  now=$(docker inspect -f '{{.Config.Image}}' "$CONTAINER")
  if [ "$now" = "$IMAGE" ] && [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" = true ]; then
    echo "$CONTAINER already runs $IMAGE"
  else
    echo "recreating $CONTAINER on $IMAGE (was $now)"
    docker rm -f "$CONTAINER" >/dev/null
    exists=
  fi
fi

if [ -z "$exists" ]; then
  # Host networking: the gateway binds 127.0.0.1 itself, so a provider URL of
  # 127.0.0.1 means this computer (not the container), as it did before, and
  # there is no docker proxy hop. The official image runs as 65532; a fresh
  # volume takes the image's own ownership, so no chown is needed.
  docker run -d --name "$CONTAINER" \
    --restart unless-stopped \
    --security-opt no-new-privileges \
    --network host \
    -e MAGPIE_ADDR=127.0.0.1:$PORT \
    -e MAGPIE_NO_STATS=1 \
    -v "$VOLUME:/config" \
    "$IMAGE" serve >/dev/null
fi

echo -n "waiting for the gateway"
for _ in $(seq 1 60); do
  if docker exec "$CONTAINER" magpie healthcheck --addr 127.0.0.1:$PORT >/dev/null 2>&1; then
    echo " ok"
    echo "$CONTAINER runs $IMAGE on 127.0.0.1:$PORT"
    exit 0
  fi
  if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" != true ]; then
    docker logs --tail 20 "$CONTAINER" >&2
    exit 1
  fi
  echo -n "."
  sleep 1
done
echo " no answer in 60s" >&2
docker logs --tail 20 "$CONTAINER" >&2
exit 1
