#!/usr/bin/env bash
# First setup of the gateway: an admin key, the core key and the platform
# provider. Idempotent; keys are only ever read from or written to files.
# Nothing secret is printed. Run after up.sh.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
[ -f "$here/magpie.env" ] || { echo "缺 $here/magpie.env；先 cp magpie.env.example magpie.env 并填好" >&2; exit 1; }
# shellcheck source=magpie.env
. "$here/magpie.env"

CONTAINER=${MAGPIE_CONTAINER:-zing-magpie}
PORT=${MAGPIE_PORT:-3437}
ROOT=http://127.0.0.1:$PORT/v1
BASE=$ROOT/magpie/admin
UPSTREAM=${MAGPIE_UPSTREAM_URL:?magpie.env has no MAGPIE_UPSTREAM_URL}
UPSTREAM_KEY_FILE=${MAGPIE_UPSTREAM_KEY_FILE:?}
KEY_MODEL=${MAGPIE_PLATFORM_MODEL:?}

umask 077
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# json_body <file> <python dict expression> — the shell can't quote a key safely.
json_body() {
  local out=$1 expr=$2
  python3 - "$out" "$expr" <<'PY'
import json, os, sys
out, expr = sys.argv[1], sys.argv[2]
env = {k: os.environ[k] for k in ('ID', 'NAME', 'KEY', 'CHAT', 'MODELS') if k in os.environ}
env['json'] = json
with open(out, 'w') as fh:
    json.dump(eval(expr, {}, env), fh)
PY
}

# api <key file> <method> <url> [body file] — the body is left in $tmp/out.json.
api() {
  local key_file=$1 method=$2 url=$3 body=${4:-} code
  local args=(-sS --noproxy '*' --max-time 90 -X "$method" -H "Authorization: Bearer $(cat "$key_file")" -H 'accept: application/json')
  [ -n "$body" ] && args+=(-H 'content-type: application/json' -d @"$body")
  code=$(curl "${args[@]}" -o "$tmp/out.json" -w '%{http_code}' "$url") || { echo "magpie is not answering on $ROOT" >&2; exit 1; }
  if [ "$code" -lt 200 ] || [ "$code" -gt 299 ]; then
    echo "$method $url -> $code" >&2
    head -c 600 "$tmp/out.json" >&2
    echo >&2
    return 1
  fi
}

key_id() { # the newest key of that name: a reset volume leaves old ones behind
  docker exec "$CONTAINER" magpie gateway-key list | awk -v n="$1" '$2 == n { id = $1 } END { print id }'
}

new_key() { # <name> <file> — prints the id
  docker exec "$CONTAINER" magpie gateway-key add "$1" >"$2"
  chmod 600 "$2"
  local id
  id=$(key_id "$1")
  [ -n "$id" ] || { echo "no id for the new $1 key" >&2; exit 1; }
  echo "$id"
}

# drop_old_keys <name> <keep id> — a reset volume leaves same-named keys behind
drop_old_keys() {
  local old
  old=$(docker exec "$CONTAINER" magpie gateway-key list | awk -v n="$1" -v k="$2" '$2 == n && $1 != k { print $1 }')
  for id in $old; do docker exec "$CONTAINER" magpie gateway-key remove "$id" >/dev/null; done
}

[ -n "$(docker ps -a --filter "name=^${CONTAINER}$" --format '{{.Names}}')" ] || { echo "$CONTAINER is not running; run up.sh first" >&2; exit 1; }
docker exec "$CONTAINER" magpie healthcheck --addr 127.0.0.1:$PORT >/dev/null || { echo "$CONTAINER is not healthy" >&2; exit 1; }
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
# Host networking keeps the peer loopback, so `local` is enough.
docker exec "$CONTAINER" magpie gateway-key admin "$admin_id" local >/dev/null
drop_old_keys zing-admin "$admin_id"
wait_admin || { echo "the admin key does not answer yet" >&2; exit 1; }

# Core key: what 噜噜 itself uses for the platform model, platform models only.
if key_matches zing-core "$MAGPIE_CORE_KEY_FILE"; then
  core_id=$(key_id zing-core)
  echo "core key already works"
else
  core_id=$(new_key zing-core "$MAGPIE_CORE_KEY_FILE")
  echo "core key made in $MAGPIE_CORE_KEY_FILE"
fi
# Re-applied every run: a key made before the model hold existed, or one whose
# hold was widened by hand, gets it back.
MODELS='["platform/*"]' json_body "$tmp/models.json" "{'key': '$core_id', 'models': json.loads(MODELS)}"
api "$MAGPIE_ADMIN_KEY_FILE" POST "$BASE/gateway-keys/models-key" "$tmp/models.json" >/dev/null
drop_old_keys zing-core "$core_id"

# The platform upstream is 噜噜's old direct gateway; its key is read from the
# file and sent as the provider key, nothing printed.
[ -s "$UPSTREAM_KEY_FILE" ] || { echo "no upstream key in $UPSTREAM_KEY_FILE" >&2; exit 1; }
key=$(cat "$UPSTREAM_KEY_FILE")
ID=platform NAME=platform CHAT=$UPSTREAM KEY=$key MODELS=$KEY_MODEL json_body "$tmp/save.json" \
  "{'id': ID, 'name': NAME, 'chat': CHAT, 'key': KEY, 'models': [MODELS]}"
if api "$MAGPIE_ADMIN_KEY_FILE" GET "$BASE/providers" && python3 -c 'import json,sys; sys.exit(0 if any(p.get("id")=="platform" for p in json.load(open(sys.argv[1])).get("providers",[])) else 1)' "$tmp/out.json"; then
  api "$MAGPIE_ADMIN_KEY_FILE" POST "$BASE/provider/save" "$tmp/save.json" >/dev/null
  echo "platform upstream updated"
else
  cp "$tmp/save.json" "$tmp/new.json"
  python3 - "$tmp/new.json" <<'PY'
import json, sys
p = json.load(open(sys.argv[1]))
p['new'] = True
json.dump(p, open(sys.argv[1], 'w'))
PY
  api "$MAGPIE_ADMIN_KEY_FILE" POST "$BASE/provider/save" "$tmp/new.json" >/dev/null
  echo "platform upstream added"
fi

ID=platform json_body "$tmp/test.json" "{'id': ID}"
api "$MAGPIE_ADMIN_KEY_FILE" POST "$BASE/provider/test" "$tmp/test.json" >/dev/null
python3 - "$tmp/out.json" <<'PY' || { echo "the upstream key does not work" >&2; exit 1; }
import json, sys
results = json.load(open(sys.argv[1])).get('results') or []
raise SystemExit(0 if any(r.get('ok') for r in results) else 1)
PY

echo "setup complete: $MAGPIE_ADMIN_KEY_FILE, $MAGPIE_CORE_KEY_FILE, platform -> $UPSTREAM"
