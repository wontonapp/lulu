#!/usr/bin/env bash
# Contract test against a throwaway gateway. Two tags, same test, no code change.
#   ./contract.sh 0.1.3900
#   ./contract.sh 0.1.4758
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
tag=${1:-${MAGPIE_TAG:?give a tag}}
name="zing-magpie-r41tmp-contract-${tag//./-}"
volume="$name"
port=${MAGPIE_CONTRACT_PORT:-3477}
net="$name-net"
bind=10.249.0.1
gw=10.249.0.2
redirect_name="$name-redirect"

if ss -ltn | grep -q ":$port "; then
  echo "port $port is taken; set MAGPIE_CONTRACT_PORT" >&2
  exit 1
fi

"$here/smokescreen.sh"
proxy_pids=()
image_pid=
cleanup() {
  [ -z "$image_pid" ] || kill "$image_pid" 2>/dev/null || true
  docker rm -f "$name" "$redirect_name" >/dev/null 2>&1 || true
  for _ in $(seq 1 10); do docker network rm "$net" >/dev/null 2>&1 && break; sleep 0.2; done
  docker volume rm "$volume" >/dev/null 2>&1 || true
  for pid in "${proxy_pids[@]}"; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT

for _ in $(seq 1 10); do docker network rm "$net" >/dev/null 2>&1 && break; sleep 0.2; done
docker network create --internal --subnet 10.249.0.0/24 --gateway "$bind" "$net" >/dev/null
docker run -d --name "$name" --network "$net" --ip "$gw" -v "$volume:/config" \
  -e MAGPIE_ADDR="$gw:$port" -e MAGPIE_NO_STATS=1 "ghcr.io/yetone/magpie:$tag" serve >/dev/null
for _ in $(seq 1 60); do
  code=$(docker exec "$name" curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://$gw:$port/healthz" 2>/dev/null || true)
  case $code in 200 | 401 | 403) break ;; esac
  sleep 1
done
case ${code:-} in 200 | 401 | 403) ;; *) docker logs "$name" >&2; exit 1 ;; esac
docker run -d --name "$redirect_name" --network "container:$name" -e GW="$gw" -e PORT="$port" node:22-slim \
  node -e 'require("http").createServer((_q,r)=>{r.writeHead(307,{location:`http://${process.env.GW}:${process.env.PORT}/v1/models`}).end()}).listen(3478,"127.0.0.1")' >/dev/null
for _ in $(seq 1 60); do
  docker exec "$name" curl -sf -o /dev/null http://127.0.0.1:3478/ >/dev/null 2>&1 && break
  sleep 0.2
done
docker exec "$name" curl -sf -o /dev/null http://127.0.0.1:3478/ >/dev/null || { docker logs "$redirect_name" >&2; exit 1; }

key=$(docker exec "$name" magpie gateway-key add contract | tail -1)
id=$(docker exec "$name" magpie gateway-key list | awk '$2 == "contract" { print $1; exit }')
docker exec "$name" magpie gateway-key admin "$id" any >/dev/null

# Same proxies as production: user egress (private ok, specials denied) and system egress.
user_raw=$(MAGPIE_EGRESS_BIND=$bind "$here/egress-args.sh" user)
mapfile -t user_args <<< "$user_raw"
env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY -u https_proxy -u http_proxy -u all_proxy MAGPIE_EGRESS_BIND=$bind "$here/bin/smokescreen" "${user_args[@]}" --listen-port 3449 >/dev/null 2>&1 &
proxy_pids+=($!)
platform_raw=$(MAGPIE_EGRESS_BIND=$bind "$here/egress-args.sh" platform)
mapfile -t platform_args <<< "$platform_raw"
env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY -u https_proxy -u http_proxy -u all_proxy MAGPIE_EGRESS_BIND=$bind "$here/bin/smokescreen" "${platform_args[@]}" --allow-address "$bind" --allow-self-connections --listen-port 3450 >/dev/null 2>&1 &
proxy_pids+=($!)
sleep 0.5
if ! ss -ltn | grep -q "$bind:18190 "; then MAGPIE_IMAGE_BIND=$bind node "$here/image-forward.mjs" >/dev/null 2>&1 & image_pid=$!; sleep 0.4; fi
exp() { curl -s -o /dev/null -w '%{http_code}' --noproxy '' -x "http://$bind:$1" --max-time 20 "$2"; }

echo "contract against $tag on $gw:$port"
cd "$root/apps/api"
MAGPIE_TEST_URL="http://$gw:$port" MAGPIE_TEST_REDIRECT="http://127.0.0.1:3478/v1" MAGPIE_TEST_ADMIN_KEY="$key" MAGPIE_TEST_USER_PROXY="http://$bind:3450" MAGPIE_TEST_BIND="$bind" npx vitest run test/magpie-contract.test.ts

echo "egress:"
[ "$(exp 3449 https://example.com/)" = 200 ] || { echo "public site fail" >&2; exit 1; }
[ "$(exp 3449 http://lvh.me:3026/v1/models)" = 407 ] || { echo "lvh fail" >&2; exit 1; }
[ "$(exp 3449 http://127.0.0.1:3026/v1/models)" = 407 ] || { echo "loopback fail" >&2; exit 1; }
[ "$(exp 3449 http://169.254.169.254/)" = 407 ] || { echo "metadata fail" >&2; exit 1; }
[ -n "${MAGPIE_UPSTREAM_URL:-}" ] || . "$here/magpie.env"
: "${MAGPIE_UPSTREAM_URL:?magpie.env lacks MAGPIE_UPSTREAM_URL}"
upstream=${MAGPIE_UPSTREAM_KEY_FILE:-$HOME/.config/wonton/magpie-key}
if [ -r "$upstream" ]; then
  code=$(curl -s -o /dev/null -w '%{http_code}' --noproxy '' -x "http://$bind:3450" --max-time 30 "${MAGPIE_UPSTREAM_URL%/}/models" -H "Authorization: Bearer $(cat "$upstream")")
  [ "$code" = 200 ] || { echo "platform upstream fail ($code)" >&2; exit 1; }
  image=$(exp 3450 http://$bind:18190/v1/models)
  case $image in 000|407|502) echo "image fail ($image)" >&2; exit 1;; esac
  echo "platform, image ok"
else
  echo "platform, image skipped (no $upstream)"
fi
echo ok
