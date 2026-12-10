#!/usr/bin/env bash
# First setup of the gateway: an admin key, a core key and the platform
# provider. Idempotent; keys only ever live in 0600 files, and curl reads the
# authorization header from one, so nothing secret rides on a command line.
# Run after up.sh.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
[ -f "$here/magpie.env" ] || { echo "缺 $here/magpie.env；先 cp magpie.env.example magpie.env 并填好" >&2; exit 1; }
# shellcheck source=magpie.env
. "$here/magpie.env"

CONTAINER=${MAGPIE_CONTAINER:-zing-magpie}
MAGPIE_EGRESS_BIND=$(docker network inspect "$CONTAINER-egress" -f '{{(index .IPAM.Config 0).Gateway}}')
MAGPIE_IP=$(docker network inspect "$CONTAINER-egress" -f '{{(index .IPAM.Config 0).Subnet}}')
MAGPIE_IP=${MAGPIE_IP%.*}.2
export MAGPIE_EGRESS_BIND
PORT=${MAGPIE_PORT:-3437}
ROOT=http://127.0.0.1:$PORT/v1
BASE=$ROOT/magpie/admin
UPSTREAM=${MAGPIE_UPSTREAM_URL:?magpie.env has no MAGPIE_UPSTREAM_URL}
UPSTREAM_KEY_FILE=${MAGPIE_UPSTREAM_KEY_FILE:?}
KEY_MODEL=${MAGPIE_PLATFORM_MODEL:?}
PLATFORM_EGRESS_URL=${MAGPIE_PLATFORM_EGRESS_URL:-$("$here/egress-args.sh" platform url)}
IMAGE_URL=${MAGPIE_IMAGE_URL:-http://$MAGPIE_EGRESS_BIND:18190/v1}
IMAGE_HEALTH=${MAGPIE_IMAGE_HEALTH:-}
IMAGE_MODEL=${MAGPIE_IMAGE_MODEL:-}

umask 077
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# auth_header <key file> — a 0600 header file for curl's -H @file.
auth_header() {
  local base
  base=$(basename "$1")
  local hdr=$tmp/auth.$base.hdr
  if [ ! -s "$hdr" ]; then
    printf 'Authorization: Bearer %s\n' "$(cat "$1")" >"$hdr"
    chmod 600 "$hdr"
  fi
  printf '%s' "$hdr"
}

# api <key file> <method> <url> [body file] — the body is left in $tmp/out.json.
api() {
  local key_file=$1 method=$2 url=$3 body=${4:-} code hdr
  hdr=$(auth_header "$key_file")
  local args=(-sS --noproxy '*' --max-time 90 -X "$method" -H @"$hdr" -H 'accept: application/json')
  [ -n "$body" ] && args+=(-H 'content-type: application/json' -d @"$body")
  code=$(curl "${args[@]}" -o "$tmp/out.json" -w '%{http_code}' "$url") || { echo "magpie is not answering on $ROOT" >&2; exit 1; }
  if [ "$code" -lt 200 ] || [ "$code" -gt 299 ]; then
    echo "$method $url -> $code" >&2
    head -c 600 "$tmp/out.json" >&2
    echo >&2
    return 1
  fi
}

# Providers carry the upstream key from its file; no key argument is passed.
json_provider() { # <out> <id> <name> <chat> <key file> <model>; explicit proxy, loopback is not auto-proxied
  python3 - "$@" "$PLATFORM_EGRESS_URL" <<'PY'
import json, sys
out, id, name, chat, key_file, model, proxy = sys.argv[1:8]
with open(key_file) as fh:
    key = fh.read().strip()
with open(out, 'w') as fh:
    json.dump({'id': id, 'name': name, 'chat': chat, 'key': key, 'models': [model], 'proxy': proxy}, fh)
PY
}

json_id() { # <out> <id>
  python3 - "$@" <<'PY'
import json, sys
with open(sys.argv[1], 'w') as fh:
    json.dump({'id': sys.argv[2]}, fh)
PY
}

json_key_models() { # <out> <key id> <model>...
  python3 - "$@" <<'PY'
import json, sys
with open(sys.argv[1], 'w') as fh:
    json.dump({'key': sys.argv[2], 'models': sys.argv[3:]}, fh)
PY
}

key_id() { # the newest key of that name: a reset volume leaves old ones behind
  docker exec "$CONTAINER" magpie gateway-key list | awk -v n="$1" '$2 == n { id = $1 } END { print id }'
}

new_key() { # <name> <file> — writes atomically, prints the id
  local name=$1 file=$2 id staged
  mkdir -p "$(dirname "$file")"
  staged=$(mktemp "$(dirname "$file")/.new.XXXXXX")
  docker exec "$CONTAINER" magpie gateway-key add "$name" >"$staged"
  chmod 600 "$staged"
  mv "$staged" "$file"
  id=$(key_id "$name")
  [ -n "$id" ] || { echo "no id for the new $name key" >&2; exit 1; }
  echo "$id"
}

# drop_old_keys <name> <keep id> — a reset volume leaves same-named keys behind
drop_old_keys() {
  local old
  old=$(docker exec "$CONTAINER" magpie gateway-key list | awk -v n="$1" -v k="$2" '$2 == n && $1 != k { print $1 }')
  for id in $old; do docker exec "$CONTAINER" magpie gateway-key remove "$id" >/dev/null; done
}

[ -n "$(docker ps -a --filter "name=^${CONTAINER}$" --format '{{.Names}}')" ] || { echo "$CONTAINER is not running; run up.sh first" >&2; exit 1; }
code=$(docker exec "$CONTAINER" curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://$MAGPIE_IP:3425/healthz" 2>/dev/null || true)
case $code in 200 | 401 | 403) ;; *) echo "$CONTAINER is not healthy ($code)" >&2; exit 1 ;; esac
# A key's masked tail in the list must be the file's: a reset volume leaves the
# file naming a key the gateway no longer knows, and loopback calls accept any
# key, so a plain request can't tell.
key_matches() { # <name> <file>
  [ -s "$2" ] || return 1
  local id masked line
  id=$(key_id "$1")
  [ -n "$id" ] || return 1
  masked=$(docker exec "$CONTAINER" magpie gateway-key list | awk -v k="$id" '$1 == k { print $4 }')
  line=$(tail -n 1 "$2" | tr -d '\n')
  [ "${masked: -6}" = "${line: -6}" ]
}

# wait_admin — the gateway reloads its keys shortly after the file changes.
wait_admin() {
  for _ in $(seq 1 50); do
    api "$MAGPIE_ADMIN_KEY_FILE" GET "$BASE/providers" >/dev/null 2>&1 && return 0
    sleep 0.2
  done
  return 1
}

# Admin key: the only key that may call the management API.
admin_id=
if key_matches zing-admin "$MAGPIE_ADMIN_KEY_FILE"; then
  admin_id=$(key_id zing-admin)
  echo "admin key already works"
else
  admin_id=$(new_key zing-admin "$MAGPIE_ADMIN_KEY_FILE")
  echo "admin key made in $MAGPIE_ADMIN_KEY_FILE"
fi
# The published port makes the peer the docker bridge, so the key needs `any`.
docker exec "$CONTAINER" magpie gateway-key admin "$admin_id" any >/dev/null
drop_old_keys zing-admin "$admin_id"
wait_admin || { echo "the admin key does not answer yet" >&2; exit 1; }

# Core key: what 噜噜 itself uses for the platform model.
if key_matches zing-core "$MAGPIE_CORE_KEY_FILE"; then
  core_id=$(key_id zing-core)
  echo "core key already works"
else
  core_id=$(new_key zing-core "$MAGPIE_CORE_KEY_FILE")
  echo "core key made in $MAGPIE_CORE_KEY_FILE"
fi
# Re-applied every run: a key made before the model hold existed, or one whose
# hold was widened by hand, gets it back.
json_key_models "$tmp/models.json" "$core_id" 'platform/*' 'image/*'
api "$MAGPIE_ADMIN_KEY_FILE" POST "$BASE/gateway-keys/models-key" "$tmp/models.json" >/dev/null
drop_old_keys zing-core "$core_id"

# upsert_provider <id> <name> <url> <key file> <model>
upsert_provider() {
  local id=$1 body=$tmp/$1.json
  json_provider "$body" "$@"
  if api "$MAGPIE_ADMIN_KEY_FILE" GET "$BASE/providers" && python3 -c 'import json,sys; sys.exit(0 if any(p.get("id")==sys.argv[2] for p in json.load(open(sys.argv[1])).get("providers",[])) else 1)' "$tmp/out.json" "$id"; then
    api "$MAGPIE_ADMIN_KEY_FILE" POST "$BASE/provider/save" "$body" >/dev/null
    echo "$id updated"
  else
    cp "$body" "$tmp/$id-new.json"
    python3 - "$tmp/$id-new.json" <<'PY'
import json, sys
p = json.load(open(sys.argv[1]))
p['new'] = True
json.dump(p, open(sys.argv[1], 'w'))
PY
    api "$MAGPIE_ADMIN_KEY_FILE" POST "$BASE/provider/save" "$tmp/$id-new.json" >/dev/null
    echo "$id added"
  fi
}

# The platform upstream is 噜噜's old direct gateway.
[ -s "$UPSTREAM_KEY_FILE" ] || { echo "no upstream key in $UPSTREAM_KEY_FILE" >&2; exit 1; }
upsert_provider platform platform "$UPSTREAM" "$UPSTREAM_KEY_FILE" "$KEY_MODEL"

json_id "$tmp/test.json" platform
api "$MAGPIE_ADMIN_KEY_FILE" POST "$BASE/provider/test" "$tmp/test.json" >/dev/null
python3 - "$tmp/out.json" <<'PY' || { echo "the upstream key does not work" >&2; exit 1; }
import json, sys
results = json.load(open(sys.argv[1])).get('results') or []
raise SystemExit(0 if any(r.get('ok') for r in results) else 1)
PY

# The image backend on the image node, through the same gateway; the tunnel may be down,
# which must not keep the platform model from working.
if [ -n "$IMAGE_URL" ]; then
  upsert_provider image image "$IMAGE_URL" /dev/null "$IMAGE_MODEL"
  if [ -n "$IMAGE_HEALTH" ] && curl -sS -f --noproxy '*' --max-time 4 -o /dev/null "$IMAGE_HEALTH"; then
    echo "image backend -> $IMAGE_URL"
  else
    echo "image backend -> $IMAGE_URL (健康检查没通，生图等 image node 恢复)" >&2
  fi
fi

echo "setup complete: $MAGPIE_ADMIN_KEY_FILE, $MAGPIE_CORE_KEY_FILE, platform -> $UPSTREAM"
