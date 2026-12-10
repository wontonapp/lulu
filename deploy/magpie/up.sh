#!/usr/bin/env bash
# The gateway 噜噜 reaches every model through. One container, own volume,
# published on loopback only. Two egress proxies (Stripe smokescreen): user
# BYOK on 3439 with no whitelist, platform/image on 3440 with private ranges.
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
NET=${CONTAINER}-egress
docker network inspect "$NET" >/dev/null 2>&1 || docker network create --internal --subnet 10.250.0.0/24 --gateway 10.250.0.1 "$NET" >/dev/null
BIND=$(docker network inspect "$NET" -f '{{(index .IPAM.Config 0).Gateway}}')
prefix=$(docker network inspect "$NET" -f '{{(index .IPAM.Config 0).Subnet}}')
MAGPIE_IP=${prefix%.*}.2

[ -n "$BIND" ] || { echo "no gateway on $NET" >&2; exit 1; }
export MAGPIE_EGRESS_BIND=$BIND MAGPIE_IMAGE_BIND=$BIND
"$here/smokescreen.sh"
SMOKE=$here/bin/smokescreen
USER_PORT=$("$here/egress-args.sh" user port)
PLATFORM_PORT=$("$here/egress-args.sh" platform port)
user_args=()
while IFS= read -r arg; do user_args+=("$arg"); done <<EOF_ARGS
$("$here/egress-args.sh" user)
EOF_ARGS
platform_args=()
while IFS= read -r arg; do platform_args+=("$arg"); done <<EOF_ARGS
$("$here/egress-args.sh" platform)
EOF_ARGS

exists=$(docker ps -a --filter "name=^${CONTAINER}$" --format '{{.Names}}')

# Units are made by scripts/up.sh; the nohup fallback covers a first run
# before they exist. A stale fallback is stopped so the units can take over.
# A foreign listener on one of our ports fails here, before anything starts.
# 18190 is also used by the existing image-node ssh tunnel on 127.0.0.1; only the
# bridge address must be free.
check_port() { # <address> <port>
  local addr=$1 port=$2 line pid cmd
  ss -ltnp | awk -v exact="$addr:$port" -v any=":$port" '$4 == exact || $4 == "0.0.0.0" any || $4 == "*" any || $4 == "[::]" any' | while read -r line; do
    pid=$(printf '%s\n' "$line" | sed -n 's/.*pid=\([0-9]*\).*/\1/p')
    cmd=$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null || true)
    case $cmd in
      *"$here/bin/smokescreen"* | *"$here/image-forward.mjs"* | *"$here/gateway-forward.mjs"*) ;;
      *) echo "port $addr:$port is used by: ${cmd:-unknown}" >&2; exit 1 ;;
    esac
  done
}

check_port "$BIND" "$USER_PORT"
check_port "$BIND" "$PLATFORM_PORT"
check_port "$BIND" 18190
check_port 127.0.0.1 "$PORT"

kill_ours() {
  pkill -f "$here/bin/smokescreen" 2>/dev/null || true
  pkill -f "$here/image-forward.mjs" 2>/dev/null || true
  for _ in $(seq 1 30); do
    pgrep -f "$here/bin/smokescreen|$here/image-forward.mjs" >/dev/null || break
    sleep 0.1
  done
}

start_proxy() {
  local port=${1:-0}
  if [ -f "$HOME/.config/systemd/user/demo-atelier-magpie-egress-user.service" ] &&
     [ -f "$HOME/.config/systemd/user/demo-atelier-magpie-egress-platform.service" ]; then
    kill_ours
    systemctl --user restart demo-atelier-magpie-egress-user demo-atelier-magpie-egress-platform demo-atelier-magpie-image-forward
    for unit in demo-atelier-magpie-egress-user demo-atelier-magpie-egress-platform demo-atelier-magpie-image-forward; do
      systemctl --user is-active --quiet "$unit" || { echo "$unit is not active" >&2; exit 1; }
    done
  else
    kill_ours
    MAGPIE_IMAGE_BIND=$BIND nohup node "$here/image-forward.mjs" >"$here/image-forward.log" 2>&1 &
    env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY -u https_proxy -u http_proxy -u all_proxy nohup "$SMOKE" "${user_args[@]}" >"$here/egress-user.log" 2>&1 &
    env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY -u https_proxy -u http_proxy -u all_proxy nohup "$SMOKE" "${platform_args[@]}" >"$here/egress-platform.log" 2>&1 &
  fi
  for _ in $(seq 1 50); do
    ss -ltn | grep -q "$BIND:$USER_PORT " && ss -ltn | grep -q "$BIND:$PLATFORM_PORT " && ss -ltn | grep -q "$BIND:18190 " && break
    sleep 0.1
  done
  ss -ltn | grep -q "$BIND:$USER_PORT " || { echo "user egress proxy did not start" >&2; exit 1; }
  ss -ltn | grep -q "$BIND:$PLATFORM_PORT " || { echo "platform egress proxy did not start" >&2; exit 1; }
  ss -ltn | grep -q "$BIND:18190 " || { echo "image forward did not start" >&2; exit 1; }
}
start_proxy

docker volume inspect "$VOLUME" >/dev/null 2>&1 || docker volume create "$VOLUME" >/dev/null
if [ -n "$exists" ]; then
  now=$(docker inspect -f '{{.Config.Image}}' "$CONTAINER")
  net=$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$CONTAINER")
  if [ "$now" = "$IMAGE" ] && [ "$net" = "$NET" ] &&
   [ "$(docker inspect -f "{{(index .NetworkSettings.Networks \"$NET\").IPAddress}}" "$CONTAINER")" = "$MAGPIE_IP" ] &&
   docker inspect -f '{{json .Config.Env}}' "$CONTAINER" | grep -q "MAGPIE_ADDR=$MAGPIE_IP:3425" &&
   [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" = true ]; then
    echo "$CONTAINER already runs $IMAGE"
  else
    echo "recreating $CONTAINER on $IMAGE (was $now, $net)"
    docker rm -f "$CONTAINER" >/dev/null
    exists=
  fi
fi

if [ -z "$exists" ]; then
  # Internal network: names resolve on the host proxy; no direct external DNS.
  # Published on loopback: the management key is `any` because the
  # peer is the docker bridge, and every provider goes out through a proxy.
  # The official image runs as 65532; a fresh volume takes the image's own
  # ownership, so no chown is needed.
  docker run -d --name "$CONTAINER" \
    --restart unless-stopped --network "$NET" --ip "$MAGPIE_IP" \
    --security-opt no-new-privileges \
    --cap-drop ALL \
    --log-opt max-size=10m --log-opt max-file=3 \
    -e MAGPIE_ADDR=$MAGPIE_IP:3425 \
    -e MAGPIE_NO_STATS=1 \
    -e MAGPIE_PROXY="http://$BIND:$USER_PORT" \
    -v "$VOLUME:/config" \
    "$IMAGE" serve >/dev/null
fi

gateway_answers() {
  local code
  code=$(docker exec "$CONTAINER" curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://$MAGPIE_IP:3425/healthz" 2>/dev/null || true)
  case $code in 200 | 401 | 403) return 0 ;; *) return 1 ;; esac
}
echo -n "waiting for the gateway"
for _ in $(seq 1 60); do
  if gateway_answers; then
    echo " ok"
    # Providers fall back to settings; their own proxy is set at save time.
    docker exec "$CONTAINER" magpie settings set proxy "http://$BIND:$USER_PORT" >/dev/null
    pkill -f "$here/gateway-forward.mjs" 2>/dev/null || true
    for _ in $(seq 1 30); do
      pgrep -f "$here/gateway-forward.mjs" >/dev/null || break
      sleep 0.1
    done
    if [ -f "$HOME/.config/systemd/user/demo-atelier-magpie-gateway.service" ]; then
      systemctl --user restart demo-atelier-magpie-gateway.service
      systemctl --user is-active --quiet demo-atelier-magpie-gateway.service || { echo "gateway forward is not active" >&2; exit 1; }
    else
      MAGPIE_GATEWAY_CONTAINER=$CONTAINER MAGPIE_GATEWAY_IP=$MAGPIE_IP MAGPIE_GATEWAY_PORT=$PORT nohup node "$here/gateway-forward.mjs" >"$here/gateway-forward.log" 2>&1 &
    fi
    for _ in $(seq 1 50); do
      ss -ltn | grep -q "127.0.0.1:$PORT " && break
      sleep 0.1
    done
    ss -ltn | grep -q "127.0.0.1:$PORT " || { echo "gateway forward did not start" >&2; exit 1; }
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
