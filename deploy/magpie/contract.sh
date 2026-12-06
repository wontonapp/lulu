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

if ss -ltn | grep -q ":$port "; then
  echo "port $port is taken; set MAGPIE_CONTRACT_PORT" >&2
  exit 1
fi

cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; docker volume rm "$volume" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$name" --network host -v "$volume:/config" \
  -e MAGPIE_ADDR=127.0.0.1:$port -e MAGPIE_NO_STATS=1 "ghcr.io/yetone/magpie:$tag" serve >/dev/null
for _ in $(seq 1 60); do
  docker exec "$name" magpie healthcheck --addr 127.0.0.1:$port >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$name" magpie healthcheck --addr 127.0.0.1:$port >/dev/null || { docker logs "$name" >&2; exit 1; }

key=$(docker exec "$name" magpie gateway-key add contract | tail -1)
id=$(docker exec "$name" magpie gateway-key list | awk '$2 == "contract" { print $1; exit }')
docker exec "$name" magpie gateway-key admin "$id" local >/dev/null

echo "contract against $tag on 127.0.0.1:$port"
cd "$root/apps/api"
MAGPIE_TEST_URL="http://127.0.0.1:$port" MAGPIE_TEST_ADMIN_KEY="$key" npx vitest run test/magpie-contract.test.ts
