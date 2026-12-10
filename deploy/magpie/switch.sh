#!/usr/bin/env bash
# One command to put the API on its own gateway: start it, set it up, point
# deploy/local.env at it and deploy. Nothing secret is printed; keys stay in
# 0600 files the API reads.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
local_env=${ATELIER_LOCAL_ENV:-$root/deploy/local.env}
[ -f "$here/magpie.env" ] || { echo "缺 $here/magpie.env；先 cp magpie.env.example magpie.env 并填好" >&2; exit 1; }
[ -f "$local_env" ] || { echo "缺 $local_env" >&2; exit 1; }
# shellcheck source=magpie.env
. "$here/magpie.env"

# A magpie.env made before the image provider existed is filled in.
for key in MAGPIE_IMAGE_URL MAGPIE_IMAGE_HEALTH MAGPIE_IMAGE_MODEL; do
  grep -q "^$key=" "$here/magpie.env" || { [ -s "$here/magpie.env" ] && printf '\n' >>"$here/magpie.env"; grep "^$key=" "$here/magpie.env.example" >>"$here/magpie.env"; }
done
# shellcheck disable=SC1090
. "$here/magpie.env"

PORT=${MAGPIE_PORT:-3437}
CORE=${MAGPIE_CORE_KEY_FILE:?magpie.env has no MAGPIE_CORE_KEY_FILE}
ADMIN=${MAGPIE_ADMIN_KEY_FILE:?magpie.env has no MAGPIE_ADMIN_KEY_FILE}
MODEL=${MAGPIE_PLATFORM_MODEL:?magpie.env has no MAGPIE_PLATFORM_MODEL}
IMAGE_HEALTH=${MAGPIE_IMAGE_HEALTH:-http://127.0.0.1:18190/health}
IMAGE_MODEL=${MAGPIE_IMAGE_MODEL:-minimax-h3-image}
IMAGE_MODEL=${IMAGE_MODEL#image/}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -p "$local_env" "$tmp/local.env"
[ -e "$local_env.before-magpie" ] || cp -p "$local_env" "$local_env.before-magpie"
# A failed deploy puts the old file back.
restore() { cp -p "$tmp/local.env" "$local_env"; }
trap 'restore' ERR

if [ "${SKIP_UP:-0}" = 1 ]; then echo "== gateway, keys (skipped)"; else
  echo "== gateway"
  "$here/up.sh"
  echo "== keys and providers"
  "$here/setup.sh"
fi

CONTAINER=${MAGPIE_CONTAINER:-zing-magpie}
MAGPIE_EGRESS_BIND=$(docker network inspect "$CONTAINER-egress" -f '{{(index .IPAM.Config 0).Gateway}}')
export MAGPIE_EGRESS_BIND
echo "== deploy/local.env -> the gateway"
EGRESS_URL=$("$here/egress-args.sh" user url) python3 - "$local_env" "$CORE" "$PORT" "$MODEL" "$ADMIN" "$IMAGE_HEALTH" "$IMAGE_MODEL" <<'PY'
import os, sys, tempfile
path, core, port, model, admin, health, image_model = sys.argv[1:8]
values = {
    'ATELIER_MODEL_BASE_URL': f'http://127.0.0.1:{port}/v1',
    'ATELIER_MODEL': f'platform/{model}',
    'ATELIER_MODEL_KEY_FILE': core,
    'ATELIER_MODEL_ADMIN_KEY_FILE': admin,
    'ZING_GATEWAY': f'http://127.0.0.1:{port}',
    'ZING_IMAGE_HEALTH': health,
    'ZING_IMAGE_MODEL': f'image/{image_model}',
    'MAGPIE_EGRESS_URL': os.environ['EGRESS_URL'],
}
seen = set()
out = []
for line in open(path):
    key = line.split('=', 1)[0].strip() if '=' in line and not line.lstrip().startswith('#') else None
    if key in values:
        out.append(f'{key}={values[key]}\n')
        seen.add(key)
    else:
        out.append(line)
for key, value in values.items():
    if key not in seen:
        out.append(f'{key}={value}\n')
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path))
with os.fdopen(fd, 'w') as fh:
    fh.writelines(out)
os.chmod(tmp, os.stat(path).st_mode & 0o777)
os.replace(tmp, path)
PY

if [ "${SKIP_UP:-0}" = 1 ]; then echo "== API (skipped)"; else
  echo "== API"
  "$root/scripts/up.sh"
fi
trap - ERR

echo "switched; previous local.env kept in $local_env.before-magpie"
