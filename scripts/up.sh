#!/bin/bash
# One command to build and start the whole Atelier stack.
# Idempotent; safe to re-run after pulling new code.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
ROOT=$PWD
PUBLIC_ENABLED_ENV=${PUBLIC_ENABLED-}
LOCAL_ENV=${ATELIER_LOCAL_ENV:-$ROOT/deploy/local.env}
if [ ! -f "$LOCAL_ENV" ]; then
  echo "缺部署本地配置 $LOCAL_ENV" >&2
  echo "从 deploy/local.env.example 复制一份，按里面的说明填好再跑" >&2
  exit 1
fi
# shellcheck disable=SC1090
. "$LOCAL_ENV"
need() { [ -n "${!1:-}" ] || { echo "deploy/local.env 缺 $1" >&2; exit 1; }; }
for key in ATELIER_DOMAIN ATELIER_APP_HOST ATELIER_APP_SHORT_HOST ATELIER_PREVIEW_HOST \
  ATELIER_LAN_APP_HOST ATELIER_LAN_PREVIEW_HOST ATELIER_FUNNEL_APP_HOST ATELIER_FUNNEL_PREVIEW_HOST \
  ATELIER_HOST_IP ATELIER_LAN_CIDR ATELIER_LAN_GATEWAY ATELIER_SANDBOX_DNS \
  ATELIER_MODEL_BASE_URL ATELIER_MODEL ATELIER_MODEL_KEY_FILE ATELIER_GEN_BACKENDS ATELIER_IMAGE_BACKENDS \
  ATELIER_CONFIG_DIR ATELIER_DNS_ENV ATELIER_FRP_ENV ATELIER_SSH_CONFIG ATELIER_TUNNEL_HOST \
  ATELIER_RUN_ROOT ATELIER_DEFAULTS_DIR ATELIER_POTIONS_DIR ATELIER_BACKUP_DIR ATELIER_ALERT_FILE \
  ATELIER_PROD_TLS_DIR ATELIER_QA_OUT; do need "$key"; done
[ ! -f "$ROOT/deploy/magpie/magpie.env" ] || . "$ROOT/deploy/magpie/magpie.env"
if [ -f "$ROOT/deploy/magpie/magpie.env" ] && [ -n "${ZING_GATEWAY:-}" ] && docker network inspect "${MAGPIE_CONTAINER:-zing-magpie}-egress" >/dev/null 2>&1; then
  MAGPIE_ACTIVE=1
  EGRESS_BIND=$(docker network inspect "${MAGPIE_CONTAINER:-zing-magpie}-egress" -f '{{(index .IPAM.Config 0).Gateway}}')
  [ -n "$EGRESS_BIND" ] || { echo "gateway egress network has no gateway" >&2; exit 1; }
  export MAGPIE_EGRESS_BIND=$EGRESS_BIND MAGPIE_IMAGE_BIND=$EGRESS_BIND
else
  MAGPIE_ACTIVE=0
fi
expand_home() { local value=$1; printf '%s' "${value/#\~/$HOME}"; }
FRP_ENV_FILE=$(expand_home "${ATELIER_FRP_ENV:-}")
NPM="corepack npm"
deps_complete() {
  [ -f node_modules/.package-lock.json ] &&
    [ -x node_modules/.bin/tsc ] && [ -x node_modules/.bin/esbuild ] &&
    [ -x node_modules/.bin/tsx ] && [ -x node_modules/.bin/vite ] && [ -x node_modules/.bin/vitest ]
}
install_dependencies() {
  echo "== dependencies"
  local lock_sha
  lock_sha=$(sha256sum package-lock.json | cut -d' ' -f1)
  if ! deps_complete || [ "$(cat data/run/deployed.lock.sha256 2>/dev/null || true)" != "$lock_sha" ]; then
    nice -n 19 $NPM ci --include=dev --no-audit --no-fund
  fi
  deps_complete || { echo "依赖安装后仍不完整" >&2; return 1; }
  # npm rewrites workspace links to an absolute path in another worktree; pin
  # them relative so the bwrap sandbox (only this repo is bound) resolves them.
  for link in '@cellar/api:../../apps/api' '@cellar/web:../../apps/web' '@cellar/shared:../../packages/shared' '@atelier/storage:../../packages/storage' '@atelier/sandboxd:../../apps/sandboxd' '@atelier/sandbox:../../packages/sandbox'; do
    name=${link%%:*}
    target=${link#*:}
    mkdir -p "node_modules/$(dirname "$name")"
    ln -sfn "$target" "node_modules/$name"
  done
}
API_PORT=3026
EDGE_PORT=3020

# Public entry switch lives in deploy/local.env; the environment wins for a
# single run.
. "$ROOT/scripts/public-enabled.sh"
PUBLIC_ENABLED=$(resolve_public_enabled "$(read_public_enabled "$LOCAL_ENV")" "$PUBLIC_ENABLED_ENV") || exit 1
export PUBLIC_ENABLED
DNS_ENV_FILE=$(expand_home "${TENCENTCLOUD_DNS_ENV:-$ATELIER_DNS_ENV}")
DNS_CRED_PRESENT=0
[ -s "$DNS_ENV_FILE" ] && DNS_CRED_PRESENT=1
PUBLIC_CERT_FILE=$(expand_home "${ATELIER_PUBLIC_CERT:-}")
PUBLIC_CERT_KEY_FILE=$(expand_home "${ATELIER_PUBLIC_CERT_KEY:-}")
STATIC_CERT=0
if [ -n "$PUBLIC_CERT_FILE" ] || [ -n "$PUBLIC_CERT_KEY_FILE" ]; then
  if [ -z "$PUBLIC_CERT_FILE" ] || [ -z "$PUBLIC_CERT_KEY_FILE" ]; then
    echo "公网静态证书要同时配 ATELIER_PUBLIC_CERT 和 ATELIER_PUBLIC_CERT_KEY" >&2
    exit 1
  fi
  STATIC_CERT=1
  if [ "$PUBLIC_ENABLED" = 1 ] && { [ ! -s "$PUBLIC_CERT_FILE" ] || [ ! -s "$PUBLIC_CERT_KEY_FILE" ]; }; then
    echo "公网静态证书配了路径但文件不在：$PUBLIC_CERT_FILE / $PUBLIC_CERT_KEY_FILE" >&2
    exit 1
  fi
fi
# Public ports have one source shared with the renderer's defaults.
APP_PUBLIC_ORIGIN_OVERRIDE=${APP_PUBLIC_ORIGIN:-}
. "$ROOT/scripts/public-origins.sh"
public_values=$(public_origins) || exit 1
eval "$public_values"
if [ "$PUBLIC_ENABLED" = 1 ] && [ "$STATIC_CERT" = 0 ] && [ "$DNS_CRED_PRESENT" = 0 ]; then
  echo "warn: 公网模式开着，但既没有静态证书也没有 DNS-01 凭据 $DNS_ENV_FILE；证书到期后无法自动续期" >&2
fi

DIRECT_APP_HOST=${DIRECT_APP_HOST:-$ATELIER_LAN_APP_HOST}
DIRECT_PREVIEW_HOST=${DIRECT_PREVIEW_HOST:-$ATELIER_LAN_PREVIEW_HOST}
export DIRECT_APP_HOST DIRECT_PREVIEW_HOST
DRAIN_TIMEOUT_MS=${DRAIN_TIMEOUT_MS:-600000}
export DRAIN_TIMEOUT_MS
# A deploy restarts the API and sandboxd; wait this long for running work.
BUSY_WAIT_SECONDS=${BUSY_WAIT_SECONDS:-300}
MODEL_KEY_FILE=${MODEL_KEY_FILE:-$(expand_home "$ATELIER_MODEL_KEY_FILE")}
MODEL_ADMIN_KEY_FILE=${MODEL_ADMIN_KEY_FILE:-$(expand_home "${ATELIER_MODEL_ADMIN_KEY_FILE:-$ATELIER_CONFIG_DIR/zing-magpie-admin.key}")}
[ "$MAGPIE_ACTIVE" = 1 ] || MODEL_ADMIN_KEY_FILE=
ZING_IMAGE_MODEL=${ZING_IMAGE_MODEL:-image/minimax-h3-image}
ZING_IMAGE_HEALTH=${ZING_IMAGE_HEALTH:-http://127.0.0.1:18190/health}
MODEL_GATEWAY=${ZING_GATEWAY:-http://127.0.0.1:3437}

# The API and the preview gate must not see the deploy user's home,
# ~/.config or docker.sock. Ubuntu's AppArmor userns restriction denies
# systemd's own user namespace, so unit-level ProtectHome/BindPaths cannot
# start here; bwrap has a profile that allows the mounts. Everything outside
# the list below is invisible, the repo is read-only, only data/ is writable.
BWRAP=(/usr/bin/bwrap
  --unshare-user --uid "$(id -u)" --gid "$(id -g)" --die-with-parent
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/sbin /sbin
  --symlink usr/lib /lib --symlink usr/lib64 /lib64
  --ro-bind /etc /etc
  --tmpfs "$HOME" --dir "$(dirname "$ROOT")"
  --dir "$HOME/.config" --dir "$ATELIER_CONFIG_DIR"
  # Only the model key is bound: the API just needs to know whether the DNS
  # credential file exists, which up.sh records as PUBLIC_DNS_CRED_PRESENT.
  --ro-bind "$MODEL_KEY_FILE" "$MODEL_KEY_FILE"
  --ro-bind "$ROOT" "$ROOT" --bind "$ROOT/data" "$ROOT/data"
  --bind /tmp /tmp --tmpfs /run --dir /run/systemd --ro-bind /run/systemd/resolve /run/systemd/resolve --proc /proc --dev /dev --chdir "$ROOT")
[ "$(dirname "$MODEL_KEY_FILE")" = "$ATELIER_CONFIG_DIR" ] || BWRAP+=(--dir "$(dirname "$MODEL_KEY_FILE")")
# Made by deploy/magpie/setup.sh; a deploy before that still starts. Its
# folder may be the model key's or one of its own.
if [ -e "$MODEL_ADMIN_KEY_FILE" ]; then
  [ "$(dirname "$MODEL_ADMIN_KEY_FILE")" = "$(dirname "$MODEL_KEY_FILE")" ] || BWRAP+=(--dir "$(dirname "$MODEL_ADMIN_KEY_FILE")")
  BWRAP+=(--ro-bind "$MODEL_ADMIN_KEY_FILE" "$MODEL_ADMIN_KEY_FILE")
fi

mkdir -p data/run data/run/lan-dns
chmod 700 data/run
exec 9>"$ROOT/data/run/up.lock"
flock 9

mkdir -p data/run data/logs data/artifacts data/storage data/tls data/tls-lan secrets

echo "== busy"
deadline=$(( $(date +%s) + BUSY_WAIT_SECONDS ))
while :; do
  if reason=$(scripts/busy-check.sh); then break; fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "$reason" >&2
    echo "等了 ${BUSY_WAIT_SECONDS}s 还有活没跑完，先不部署；跑完再执行一次" >&2
    exit 2
  fi
  echo "$reason；继续等（最多 ${BUSY_WAIT_SECONDS}s）"
  sleep 10
done
chmod 700 data/tls secrets
scripts/secrets.sh
# Render the files that carry site values (edge, preview list, egress, frp,
# units) from deploy/template with deploy/local.env. Committed copies under
# deploy/ are the generic examples; the runtime ones live under data/.
ATELIER_DEPLOY=$ROOT/data/deploy
node scripts/render-deploy.mjs "$ATELIER_DEPLOY"
ATELIER_HOST_IP=$ATELIER_HOST_IP ATELIER_DOMAIN=$ATELIER_DOMAIN \
  SQUID_CONF=$ATELIER_DEPLOY/egress/squid.conf node deploy/egress/selftest.mjs >/dev/null
export PREVIEW_ORIGINS_FILE=$ATELIER_DEPLOY/preview-sources.json



# One list (the rendered preview-sources.json) feeds the CSP, the gate and the API.
printf 'add_header Content-Security-Policy "%s" always;\n' "$(scripts/preview-sources.sh csp)" > data/run/preview-csp.conf.new
mv data/run/preview-csp.conf.new data/run/preview-csp.conf
# The funnel app server frames a preview on another node; the host lives only in
# the entry list above.
printf 'set $zing_preview %s;\n' "$(scripts/preview-sources.sh funnel)" > data/run/funnel-preview.conf.new
mv data/run/funnel-preview.conf.new data/run/funnel-preview.conf

if curl -sf -m 1 "http://127.0.0.1:$EDGE_PORT/healthz" >/dev/null 2>&1; then
  echo "stack already answers on $EDGE_PORT; rebuilding and restarting"
fi

# Building twice from identical bytes is pure loss; a stamp over the inputs decides.
stamp_of() {
  local p
  for p in "$@"; do
    if [ -d "$p" ]; then find "$p" -type f -print | LC_ALL=C sort | xargs -d '\n' sha256sum
    else sha256sum "$p"; fi
  done | sha256sum | cut -d' ' -f1
}
build_once() {
  local name=$1 out=$2 cmd=$3 now
  shift 3
  now=$(stamp_of "$@")
  if [ -e "$out" ] && [ "$(cat "data/run/build-$name.sha256" 2>/dev/null || true)" = "$now" ]; then
    echo "$name up to date"
    return
  fi
  eval "$cmd"
  printf '%s\n' "$now" > "data/run/build-$name.sha256"
}

# Recreate a container only when its image or mounted config moved; the
# running one is otherwise exactly what this deploy would start.
container_once() {
  local name=$1 run=$2 now image
  shift 2
  image=$(docker image inspect -f '{{.Id}}' "$1" 2>/dev/null || echo "$1")
  shift
  now=$(printf '%s\n' "$image" | cat - <(stamp_of "$@") | sha256sum | cut -d' ' -f1)
  if [ -n "$(docker ps -q -f "name=^${name}$" 2>/dev/null)" ] && [ "$(cat "data/run/container-$name.sha256" 2>/dev/null || true)" = "$now" ]; then
    echo "$name up to date"
    return 1
  fi
  docker rm -f "$name" >/dev/null 2>&1 || true
  "$run"
  printf '%s\n' "$now" > "data/run/container-$name.sha256"
}
install_dependencies
echo "== shared / storage / api / sandboxd / web"
# Sources of the linked packages are inputs too: their tsconfig reads the .ts files.
PKG_SRC="packages/shared/src packages/storage/src packages/sandbox/src tsconfig.base.json"
build_once shared packages/shared/dist/index.js "nice -n 19 \$NPM run build -w @cellar/shared" packages/shared/src packages/shared/tsconfig.json tsconfig.base.json
build_once storage packages/storage/dist/index.js "nice -n 19 \$NPM run build -w @atelier/storage" packages/storage/src packages/storage/tsconfig.json tsconfig.base.json
build_once api apps/api/dist/index.js "nice -n 19 \$NPM run build -w @cellar/api" apps/api/src apps/api/tsconfig.json apps/api/tsconfig.build.json $PKG_SRC
if [ -f apps/sandboxd/package.json ]; then
  build_once sandboxd apps/sandboxd/dist/index.js "nice -n 19 \$NPM run build -w @atelier/sandboxd" apps/sandboxd/src apps/sandboxd/tsconfig.json $PKG_SRC
fi
build_once pick deploy/claude/pick.js "nice -n 19 ./node_modules/.bin/esbuild deploy/claude/pick-entry.ts --bundle --format=iife --minify --outfile=deploy/claude/pick.js" deploy/claude/pick-entry.ts deploy/claude/claude.js
build_once web apps/web/dist/index.html "nice -n 19 bash scripts/keep-web-assets.sh build data/run/web-assets apps/web/dist/assets -- $NPM run build -w @cellar/web" apps/web/src apps/web/public apps/web/index.html apps/web/vite.config.ts apps/web/tsconfig.json apps/web/tsconfig.build.json $PKG_SRC
test -s apps/web/dist/index.html
# umask 077 above; nginx in the edge container still reads the site files.
chmod -R a+rX apps/web/dist

# Dry-run the DB upgrade on the production shape before anything is stopped:
# structure only (sqlite3 -readonly .schema), fresh temp file, new dist.
schema_rehearsal() {
  local dir tmp rc
  dir=$(mktemp -d) || return 1
  tmp=$dir/upgrade.db
  if [ -s data/atelier.db ]; then
    # .schema also prints SQLite-internal and FTS shadow tables, which cannot
    # be replayed; structure comes from everything else.
    sqlite3 -readonly data/atelier.db \
      "SELECT sql || ';' FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT IN ('sqlite_sequence','sqlite_stat1','history_fts_data','history_fts_idx','history_fts_docsize','history_fts_config') ORDER BY rowid" \
      > "$dir/schema.sql"
    rc=$?
    [ "$rc" = 0 ] || { rm -rf "$dir"; return "$rc"; }
    sqlite3 "$tmp" < "$dir/schema.sql"
    rc=$?
    [ "$rc" = 0 ] || { rm -rf "$dir"; return "$rc"; }
  fi
  ( cd apps/api && node --input-type=module -e 'const { Db } = await import("./dist/db.js"); const db = new Db(process.argv[1]); db.close()' "$tmp" )
  rc=$?
  rm -rf "$dir"
  return "$rc"
}

api_load_check() {
  (cd apps/api && timeout 30 node --input-type=module -e 'await import("./dist/app.js")')
}

echo "== schema rehearsal"
if ! schema_rehearsal; then
  echo "数据库升级演练失败；旧 API 没停，先修再部署" >&2
  exit 1
fi

echo "== api load check"
if ! api_load_check; then
  rm -f data/run/build-api.sha256
  echo "新构建的 API 加载失败；旧 API 没停，先修编译错误再部署" >&2
  exit 1
fi

# The restart decision waits for api.env and the unit: a switch or rollback
# only changes those, not the compiled code.
echo "== sandbox image"
if [ -e data/run/sandbox-image.stamp ] && [ -z "$(find sandbox -type f -newer data/run/sandbox-image.stamp -print -quit 2>/dev/null)" ]; then
  echo "up to date"
else
  ARCH=$(uname -m)
  case "$ARCH" in x86_64) ARCH=amd64 ;; aarch64) ARCH=arm64 ;; esac
  PROXY_ARGS=()
  for key in HTTP_PROXY HTTPS_PROXY http_proxy https_proxy NO_PROXY no_proxy; do
    value=$(eval "printf '%s' \"\${$key:-}\"")
    [ -n "$value" ] && PROXY_ARGS+=(--build-arg "$key=$value")
  done
  DOCKER_BUILDKIT=0 nice -n 19 docker build -q --build-arg TARGETARCH=$ARCH "${PROXY_ARGS[@]}" -t demo-atelier-sandbox:dev -f sandbox/Dockerfile . >/dev/null
  touch data/run/sandbox-image.stamp
fi

echo "== edge secret and LAN zones"
[ -s data/run/edge.key ] || { openssl rand -hex 24 > data/run/edge.key; chmod 600 data/run/edge.key; }
printf 'map $host $zing_edge { default "%s"; }\n' "$(cat data/run/edge.key)" > data/run/edge-secret.conf
chmod 600 data/run/edge-secret.conf
LAN_CIDR=${LAN_CIDR:-$ATELIER_LAN_CIDR}
# 1.1.1.1 is only a route probe; public on purpose.
HOST_IP=$(ip route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')
HOST_IP=${HOST_IP:-$ATELIER_HOST_IP}
{
  echo 'geo $remote_is_office {'
  echo '  default 0;'
  echo "  $LAN_CIDR 1;"
  echo '}'
  echo 'geo $remote_is_local {'
  echo '  default 0;'
  echo '  127.0.0.0/8 1;'
  echo '  169.254.0.0/16 1;'
  [ -n "$HOST_IP" ] && echo "  $HOST_IP/32 1;"
  echo '}'
} > data/run/lan-zone.conf

# Port 80 has no certificate of its own. Local-only sends visitors to the LAN
# http entry; with the public entry on, to the TLS name as before.
if [ "$PUBLIC_ENABLED" = 1 ]; then
  echo "return 301 https://\$tls_host$PUBLIC_PORT_SUFFIX\$request_uri;" > data/run/http-redirect.conf
elif [ -n "$HOST_IP" ]; then
  printf 'return 301 http://%s:3020$request_uri;\n' "$HOST_IP" > data/run/http-redirect.conf
else
  echo 'return 301 http://$host:3020$request_uri;' > data/run/http-redirect.conf
fi

# The API runs in a bwrap with an empty home, so the material directory is
# mirrored into data/ (xfs reflinks keep it cheap). The source is always the
# local.env ATELIER_* path: a sourced api.env can export ZING_* pointing at the
# data mirror itself, which the copy deletes before reading.
# UI entry assets sit beside characters; a separate env var would only repeat
# the same parent and drift. Missing files make the design entry visibly black,
# so mirror and verify them with the material trees instead of starting anyway.
UI_SRC="$(dirname "$(expand_home "$ATELIER_DEFAULTS_DIR")")/ui"
UI_REQUIRED=(mint-entry-character.mp4 mint-entry-character-poster.png mint-entry-transform.mp4 mint-entry-transform-poster.png)

check_ui_assets() {
  local file missing=0
  for file in "${UI_REQUIRED[@]}"; do
    [ -f "$UI_SRC/$file" ] || { echo "缺界面素材：$UI_SRC/$file（放到 $UI_SRC 下）" >&2; missing=1; }
  done
  return "$missing"
}

mirror_defaults() {
  local kind src root target
  root=$(realpath -m "$PWD/data/defaults")
  # Validate every source before removing anything; a source inside the mirror
  # would otherwise delete itself before the copy.
  for pair in "characters:$ATELIER_DEFAULTS_DIR" "potions:$ATELIER_POTIONS_DIR" "ui:$UI_SRC"; do
    src=$(expand_home "${pair#*:}")
    [ -d "$src" ] || continue
    target=$(realpath -m "$src")
    case "$target/" in
      "$root/"*) echo "素材源不能放在 data/defaults 里，up.sh 会先清空它再镜像：$src" >&2; return 1 ;;
    esac
  done
  for pair in "characters:$ATELIER_DEFAULTS_DIR" "potions:$ATELIER_POTIONS_DIR" "ui:$UI_SRC"; do
    kind=${pair%%:*}
    src=$(expand_home "${pair#*:}")
    [ -d "$src" ] || continue
    mkdir -p data/defaults
    rm -rf "data/defaults/$kind"
    cp -aLr --reflink=auto "$src" "data/defaults/$kind"
  done
}
echo "== default characters"
mirror_defaults
check_ui_assets || exit 1

echo "== runtime env"
{
  echo "NODE_ENV=production"
  echo "HOST=127.0.0.1"
  echo "PORT=$API_PORT"
  echo "TRUST_PROXY=1"
  echo "LOG_LEVEL=info"
  echo "DATA_DIR=$ROOT/data"
  echo "ZING_DEFAULTS_DIR=$ROOT/data/defaults/characters"
  echo "ZING_DEFAULT_POTIONS_DIR=$ROOT/data/defaults/potions"
  echo "DB_PATH=$ROOT/data/atelier.db"
  echo "STORAGE_ROOT=$ROOT/data/storage"
  echo "ARTIFACTS_DIR=$ROOT/data/artifacts"
  echo "PREVIEW_MAP=$ROOT/data/previews.json"
  if [ "$PUBLIC_ENABLED" = 1 ]; then
    echo "APP_PUBLIC_ORIGIN=${APP_PUBLIC_ORIGIN_OVERRIDE:-$APP_PUBLIC_ORIGIN}"
    echo "PREVIEW_PUBLIC_ORIGIN=$PREVIEW_PUBLIC_ORIGIN"
  else
    [ -n "$APP_PUBLIC_ORIGIN_OVERRIDE" ] && echo "APP_PUBLIC_ORIGIN=$APP_PUBLIC_ORIGIN_OVERRIDE"
    echo "PREVIEW_PUBLIC_ORIGIN=http://$ATELIER_HOST_IP:3027"
  fi
  echo "PUBLIC_ENABLED=$PUBLIC_ENABLED"
  echo "PUBLIC_DNS_CRED_PRESENT=$DNS_CRED_PRESENT"
  echo "PUBLIC_CERT_STATIC=$STATIC_CERT"
  echo "PREVIEW_ORIGINS_FILE=$PREVIEW_ORIGINS_FILE"
  echo "PREVIEW_SECRET=$(cat secrets/preview.key)"
  echo "SESSION_SECRET=$(cat secrets/session.key)"
  echo "API_KEY=$(cat secrets/api.key)"
  echo "ATELIER_ADMIN_PASSWORD_FILE=$ROOT/secrets/admin-password"
  echo "MODEL_KEY_FILE=$MODEL_KEY_FILE"
  echo "MODEL_ADMIN_KEY_FILE=$MODEL_ADMIN_KEY_FILE"
  [ "$MAGPIE_ACTIVE" = 0 ] || echo "MAGPIE_EGRESS_URL=http://$EGRESS_BIND:$("$ROOT/deploy/magpie/egress-args.sh" user port)"
  echo "ATELIER_FRP_ENV=$ATELIER_FRP_ENV"
  echo "MODEL_BASE_URL=${MODEL_BASE_URL:-$ATELIER_MODEL_BASE_URL}"
  echo "MODEL=${MODEL:-$ATELIER_MODEL}"
  echo "ZING_GEN_BACKENDS='${ZING_GEN_BACKENDS:-$ATELIER_GEN_BACKENDS}'"
  image_default=$ATELIER_IMAGE_BACKENDS
  if [ -z "${ZING_IMAGE_BACKENDS:-}" ] && [ "$MAGPIE_ACTIVE" = 1 ]; then
    image_default=$(ATELIER_IMAGE_BACKENDS="$ATELIER_IMAGE_BACKENDS" IMAGE_BASE_URL="$MODEL_GATEWAY" IMAGE_KEY_FILE="$MODEL_KEY_FILE" IMAGE_MODEL="$ZING_IMAGE_MODEL" IMAGE_HEALTH="$ZING_IMAGE_HEALTH" node "$ROOT/deploy/magpie/image-backends.mjs")
  fi
  echo "ZING_IMAGE_BACKENDS='${ZING_IMAGE_BACKENDS:-$image_default}'"
  echo "SEARXNG_URL=http://127.0.0.1:3023"
  echo "EXEC_URL=http://127.0.0.1:3022"
  echo "OFFICE_URL=http://10.203.0.2:3000"
  echo "EXEC_TOKEN=$(cat secrets/exec.key)"
  echo "EDGE_SECRET_FILE=$ROOT/data/run/edge.key"
  echo "EXEC_PROBE_MS=5000"
  # App tokens; the app register lands with the plugin route.
  echo "APP_TOKEN_ISSUER=${APP_TOKEN_ISSUER:-lulu}"
  echo "APP_TOKEN_TTL_SECONDS=${APP_TOKEN_TTL_SECONDS:-600}"
  echo "EXEC_LOCAL_FALLBACK=0"
  [ -n "${ATELIER_FEISHU_APP_ID:-}" ] && printf 'FEISHU_APP_ID=%s\nFEISHU_APP_SECRET=%s\n' "$ATELIER_FEISHU_APP_ID" "${ATELIER_FEISHU_APP_SECRET:-}"
  [ -n "${ATELIER_WECOM_BOT_ID:-}" ] && printf 'WECOM_BOT_ID=%s\nWECOM_BOT_SECRET=%s\n' "$ATELIER_WECOM_BOT_ID" "${ATELIER_WECOM_BOT_SECRET:-}"
  echo "NO_PROXY=127.0.0.1,localhost,::1,10.203.0.2"
  echo "MAX_STEPS=300"
  echo "MODEL_TIMEOUT_MS=180000"
  [ -n "${MODEL_REASONING:-}" ] && echo "MODEL_REASONING=$MODEL_REASONING"
  [ -n "${MODEL_MAX_OUTPUT_TOKENS:-}" ] && echo "MODEL_MAX_OUTPUT_TOKENS=$MODEL_MAX_OUTPUT_TOKENS"
  echo "DRAIN_TIMEOUT_MS=$DRAIN_TIMEOUT_MS"
  # Relay echo + office fast lane (lan.* resolve to the LAN IP in public DNS).
  echo "PUBLIC_ECHO_URL=${PUBLIC_ECHO_URL:-$APP_PUBLIC_ORIGIN/__zing/whoami}"
  [ -n "${PUBLIC_EGRESS_OVERRIDE:-}" ] && echo "PUBLIC_EGRESS_OVERRIDE=$PUBLIC_EGRESS_OVERRIDE"
  echo "DIRECT_TLS_DIR=$ROOT/data/tls-lan"
  echo "DIRECT_APP_HOST=$DIRECT_APP_HOST"
  echo "DIRECT_PREVIEW_HOST=$DIRECT_PREVIEW_HOST"
  echo "DIRECT_DOMAIN=$ATELIER_DOMAIN"
  echo "COOKIE_DOMAIN=$ATELIER_DOMAIN"
  echo "ATELIER_HOST_IP=$ATELIER_HOST_IP"
  echo "DIRECT_DNS_SERVER=${DIRECT_DNS_SERVER:-119.29.29.29}" # public on purpose
  if [ -n "${DIRECT_ENABLED:-}${DIRECT_DNS_CHECK:-}" ]; then
    [ -n "${DIRECT_DNS_CHECK:-}" ] && echo "DIRECT_DNS_CHECK=$DIRECT_DNS_CHECK"
  fi
  if [ -n "${WEBHOOK_ALLOWED_NETS:-}" ]; then
    echo "WEBHOOK_ALLOWED_NETS=$WEBHOOK_ALLOWED_NETS"
  fi
  if [ -n "${FETCH_ALLOWED_NETS:-}" ]; then
    echo "FETCH_ALLOWED_NETS=$FETCH_ALLOWED_NETS"
  fi
  echo "CONNECTORS_ACL_DIR=$ROOT/data/egress/connector-acl"
  if [ "$PUBLIC_ENABLED" = 1 ]; then
    echo "CONNECTOR_OAUTH_ORIGIN=${CONNECTOR_OAUTH_ORIGIN:-$APP_PUBLIC_ORIGIN}"
  else
    echo "CONNECTOR_OAUTH_ORIGIN=${CONNECTOR_OAUTH_ORIGIN:-https://$ATELIER_FUNNEL_APP_HOST}"
  fi
  echo "SANDBOX_HTTP_PROXY=http://172.30.0.2:3128"
  echo "SANDBOX_CONNECTOR_PROXY=http://10.202.0.2:3129"
  echo "CONNECTORS_KEY_FILE=$ROOT/secrets/connectors.key"
  [ -s secrets/deepseek.key ] && echo "DEEPSEEK_KEY_FILE=$ROOT/secrets/deepseek.key"
} > data/run/api.env.new
mv data/run/api.env.new data/run/api.env
chmod 600 data/run/api.env

{
  echo "SANDBOXD_HOST=127.0.0.1"
  echo "SANDBOXD_PORT=3022"
  echo "SANDBOXD_KEY_FILE=$ROOT/secrets/exec.key"
  echo "STORAGE_ROOT=$ROOT/data/storage"
  echo "MIRAGE_STATE_DIR=$ROOT/data/mirage"
  echo "SANDBOX_IMAGE=demo-atelier-sandbox:dev"
  echo "SANDBOX_NETWORK=demo-atelier-sandbox-internal"
  echo "CONNECTOR_NETWORK=demo-atelier-connector-internal"
  echo "CONNECTOR_NETWORK_SUBNET=10.202.0.0/24"
  echo "CONNECTOR_NETWORK_GATEWAY=10.202.0.1"
  echo "ATELIER_HOST_IP=$ATELIER_HOST_IP"
  echo "SANDBOX_DNS=$ATELIER_SANDBOX_DNS"
  echo "SANDBOX_HTTP_PROXY=http://172.30.0.2:3128"
  echo "SANDBOX_CONNECTOR_PROXY=http://10.202.0.2:3129"
  echo "EGRESS_ACL_DIR=$ROOT/data/egress/connector-acl"
  echo "SEARXNG_URL=http://127.0.0.1:3023"
  echo "MAX_USER_SANDBOXES=12"
  echo "MAX_USER_CPU=8"
  echo "MAX_USER_MEM_MB=8192"
  echo "IDLE_PAUSE_MS=180000"
  echo "IDLE_DESTROY_MS=900000"
  echo "WARM_L1=1"
  echo "WARM_L2=1"
} > data/run/sandboxd.env.new
mv data/run/sandboxd.env.new data/run/sandboxd.env
chmod 600 data/run/sandboxd.env


echo "== user units"
mkdir -p "$HOME/.config/systemd/user"
unit() {
  local name=$1 description=$2 envfile=$3 main=$4 timeout=${5:-15} confined=${6:-}
  local exec="/usr/bin/node $main"
  local extra=
  if [ -n "$confined" ]; then
    local -a wrap=("${BWRAP[@]}")
    # ROOT is bound whole; hide secrets and runtime keys again, then re-bind
    # only what this unit actually reads.
    wrap+=(--tmpfs "$ROOT/secrets")
    wrap+=(--tmpfs "$ROOT/data/run")
    case "$name" in
      demo-atelier-api)
        wrap+=(--ro-bind "$ROOT/secrets/admin-password" "$ROOT/secrets/admin-password")
        wrap+=(--ro-bind "$ROOT/data/run/edge.key" "$ROOT/data/run/edge.key")
        wrap+=(--ro-bind "$ROOT/secrets/connectors.key" "$ROOT/secrets/connectors.key")
        # Written by the DNS unit whenever it runs; the directory exists already.
        wrap+=(--ro-bind "$ROOT/data/run/lan-dns" "$ROOT/data/run/lan-dns")
        [ -s "$ROOT/secrets/deepseek.key" ] && wrap+=(--ro-bind "$ROOT/secrets/deepseek.key" "$ROOT/secrets/deepseek.key")
        ;;
      demo-atelier-preview) wrap+=(--ro-bind "$ROOT/secrets/preview.key" "$ROOT/secrets/preview.key") ;;
    esac
    exec="${wrap[*]} /usr/bin/node $main"
    extra=$'NoNewPrivileges=yes\nRestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK'
  fi
  cat > "$HOME/.config/systemd/user/$name.service" <<EOF
[Unit]
Description=$description
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=$ROOT
EnvironmentFile=$envfile
ExecStart=$exec
$extra
Restart=always
RestartSec=2
TimeoutStopSec=$timeout
UMask=0000

[Install]
WantedBy=default.target
EOF
}
unit demo-atelier-api "Atelier API (demo)" "$ROOT/data/run/api.env" "$ROOT/apps/api/dist/index.js" 660 confined
api_state_now=$(printf '%s %s\n' "$(cat data/run/build-api.sha256)" "$(sha256sum data/run/api.env "$HOME/.config/systemd/user/demo-atelier-api.service" | sha256sum | cut -d' ' -f1)" | sha256sum | cut -d' ' -f1)
restart_api=0
[ "$(cat data/run/api-running.sha256 2>/dev/null || true)" = "$api_state_now" ] &&
  curl -sf -m 2 http://127.0.0.1:3026/healthz >/dev/null 2>&1 || restart_api=1

echo "== edge ports"
# Nobody may sit on a port the new edge needs while we drain the old API; the
# running edge's own pids are the ones allowed to hold them.
edge_pids=$(docker top demo-atelier-edge -eo pid 2>/dev/null | tail -n +2 | tr '\n' ' ' || true)
if ! scripts/edge-ports.sh "$ATELIER_DEPLOY/edge" $edge_pids; then
  echo "edge 要的端口被别人占着，这次没 drain；处理完再跑 scripts/up.sh" >&2
  exit 1
fi

if [ "$restart_api" = 0 ]; then
  echo "== drain API (unchanged, kept running)"
else
  echo "== drain API"
  scripts/drain-api.sh demo-atelier-api
fi

# Past this point the old API is gone and the new dist is already built.
# Whatever fails later must not leave the site without an API: restart it,
# then still fail so the merge lock keeps the FAILED state.
recover_api() {
  local status=$?
  trap - EXIT
  if [ "$status" != 0 ]; then
    echo "部署失败，API 已重新拉起" >&2
    systemctl --user start demo-atelier-api || true
    for _ in $(seq 1 150); do
      curl -sf -m 2 "http://127.0.0.1:$EDGE_PORT/healthz" >/dev/null 2>&1 && break
      sleep 0.2
    done
    curl -sf -m 2 "http://127.0.0.1:$EDGE_PORT/healthz" >/dev/null 2>&1 ||
      echo "API 重新拉起后仍不健康；用 systemctl --user status demo-atelier-api 看日志" >&2
  fi
  exit "$status"
}
trap recover_api EXIT

echo "== containers"
mkdir -p data/egress/connector-acl
# MCP processes die with the daemons below; their per-container rules go too.
rm -f data/egress/connector-acl/ip-*.conf
printf '# connector ACLs are generated per live container\n' > data/egress/connector-acl/000-empty.conf
docker network inspect demo-atelier-net >/dev/null 2>&1 || docker network create --subnet 10.201.0.0/16 demo-atelier-net >/dev/null
docker network inspect demo-atelier-sandbox-internal >/dev/null 2>&1 || \
  docker network create --internal --subnet 172.30.0.0/24 --gateway 172.30.0.1 \
    demo-atelier-sandbox-internal >/dev/null
printf 'SEARXNG_SECRET=%s\n' "$(cat secrets/searxng.secret)" > data/run/searxng.env.new
mv data/run/searxng.env.new data/run/searxng.env
chmod 600 data/run/searxng.env
run_searxng() {
  docker run -d --name demo-atelier-searxng --restart unless-stopped \
    --log-opt max-size=20m --log-opt max-file=3 \
    --network demo-atelier-net --network demo-atelier-sandbox-internal \
    -p 127.0.0.1:3023:8080 \
    -v "$ROOT/deploy/searxng/settings.yml:/etc/searxng/settings.yml:ro" \
    -v "$ROOT/deploy/searxng/engines/sogou.py:/usr/local/searxng/searx/engines/sogou.py:ro" \
    --env-file data/run/searxng.env \
    --cap-drop ALL --security-opt no-new-privileges --memory 512m \
    searxng/searxng >/dev/null
}
container_once demo-atelier-searxng run_searxng searxng/searxng deploy/searxng/settings.yml data/run/searxng.env || true

# Office previews: Gotenberg runs the shipped LibreOffice, so sandboxd and the
# sandbox image no longer carry one. It sits alone on an internal bridge: no
# route to the LAN, the host's public IPs or the metadata service. The API
# reaches it through the host side of that bridge.
GOTENBERG_IMAGE=$(cat deploy/gotenberg/image)
docker network inspect demo-atelier-office-internal >/dev/null 2>&1 || \
  docker network create --internal --subnet 10.203.0.0/24 --gateway 10.203.0.1 \
    demo-atelier-office-internal >/dev/null
printf 'API_TIMEOUT=120s\nAPI_BODY_LIMIT=70MB\nAPI_DISABLE_DOWNLOAD_FROM=true\nCHROMIUM_DISABLE_ROUTES=true\nLIBREOFFICE_AUTO_START=true\nLIBREOFFICE_MAX_QUEUE_SIZE=8\n' > data/run/gotenberg.env.new
mv data/run/gotenberg.env.new data/run/gotenberg.env
chmod 600 data/run/gotenberg.env
run_gotenberg() {
  docker run -d --name demo-atelier-gotenberg --restart unless-stopped \
    --log-opt max-size=20m --log-opt max-file=3 \
    --network demo-atelier-office-internal --ip 10.203.0.2 \
    --env-file data/run/gotenberg.env \
    --cap-drop ALL --security-opt no-new-privileges --memory 2g \
    --pids-limit 256 --cpus 2 \
    "$GOTENBERG_IMAGE" >/dev/null
}
container_once demo-atelier-gotenberg run_gotenberg "$GOTENBERG_IMAGE" data/run/gotenberg.env || true

# Sandbox egress: internal bridge + the only reachable exit is this squid.
# It lives on the normal bridge too, so it can go to the internet; the rules
# refuse loopback, RFC1918, metadata and the app domain.
# Connector containers sit on their own internal bridge; 3129 is bound there so
# they cannot reach the agent-only 3128 listener.
docker network inspect demo-atelier-connector-internal >/dev/null 2>&1 || \
  docker network create --internal --subnet 10.202.0.0/24 --gateway 10.202.0.1 \
    demo-atelier-connector-internal >/dev/null
run_egress() {
  docker create --name demo-atelier-egress --restart unless-stopped \
    --log-opt max-size=20m --log-opt max-file=3 \
    --network demo-atelier-net --read-only --tmpfs /tmp \
    --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID --cap-add DAC_OVERRIDE \
    --security-opt no-new-privileges \
    -v "$ATELIER_DEPLOY/egress/squid.conf:/etc/squid/squid.conf:ro" \
    -v "$ROOT/data/egress/connector-acl:/etc/squid/connector-acl:ro" \
    ubuntu/squid@sha256:6a097f68bae708cedbabd6188d68c7e2e7a38cedd05a176e1cc0ba29e3bbe029 >/dev/null
}
container_once demo-atelier-egress run_egress \
  ubuntu/squid@sha256:6a097f68bae708cedbabd6188d68c7e2e7a38cedd05a176e1cc0ba29e3bbe029 \
  deploy/egress/squid.conf || true
docker network connect --ip 172.30.0.2 demo-atelier-sandbox-internal demo-atelier-egress >/dev/null 2>&1 || true
docker network connect --ip 10.202.0.2 demo-atelier-connector-internal demo-atelier-egress >/dev/null 2>&1 || true
docker start demo-atelier-egress >/dev/null 2>&1 || true

if [ "$PUBLIC_ENABLED" = 1 ] && [ "$STATIC_CERT" = 1 ]; then
  install -m 600 "$PUBLIC_CERT_FILE" data/tls/fullchain.pem
  install -m 600 "$PUBLIC_CERT_KEY_FILE" data/tls/privkey.pem
fi

if [ ! -s data/tls/fullchain.pem ] || [ ! -s data/tls/privkey.pem ]; then
  echo "warn: no certificate in data/tls; generating a 7-day self-signed placeholder" >&2
  if [ "$PUBLIC_ENABLED" = 1 ]; then
    echo "      (browsers will warn until scripts/tls-issue.sh installs the real pair)" >&2
  else
    echo "      (只本地模式：:443/:3025 用自签占位，浏览器会警告；局域网 http 入口不受影响)" >&2
  fi
  openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj "/CN=$ATELIER_APP_SHORT_HOST" \
    -addext "subjectAltName=DNS:$ATELIER_APP_SHORT_HOST,DNS:$ATELIER_APP_HOST,DNS:$ATELIER_PREVIEW_HOST" \
    -keyout data/tls/privkey.pem -out data/tls/fullchain.pem
  chmod 600 data/tls/fullchain.pem data/tls/privkey.pem
fi
if [ ! -s data/tls-lan/fullchain.pem ] || [ ! -s data/tls-lan/privkey.pem ]; then
  echo "warn: no LAN direct certificate; generating a 7-day self-signed placeholder" >&2
  openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj "/CN=$ATELIER_LAN_APP_HOST" \
    -addext "subjectAltName=DNS:$ATELIER_LAN_APP_HOST,DNS:$ATELIER_LAN_PREVIEW_HOST" \
    -keyout data/tls-lan/privkey.pem -out data/tls-lan/fullchain.pem
  chmod 600 data/tls-lan/fullchain.pem data/tls-lan/privkey.pem
fi
# A read-only rootfs cannot mount onto a path that does not exist, so the
# shared locations go over the image's conf.d/default.conf.
# With every capability dropped, root still needs DAC_OVERRIDE to read the 600
# key and NET_BIND_SERVICE to bind 80/443.
run_edge() {
  docker run -d --name demo-atelier-edge --restart unless-stopped \
    --log-opt max-size=20m --log-opt max-file=3 \
    --network host --read-only --tmpfs /tmp --tmpfs /var/cache/nginx \
    --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID \
    --cap-add DAC_OVERRIDE --cap-add NET_BIND_SERVICE \
    --security-opt no-new-privileges \
    -v "$ATELIER_DEPLOY/edge/nginx.conf:/etc/nginx/nginx.conf:ro" \
    -v "$ROOT/data/run/edge-secret.conf:/etc/nginx/conf.d/edge-secret.conf:ro" \
    -v "$ROOT/data/run/lan-zone.conf:/etc/nginx/conf.d/lan-zone.conf:ro" \
    -v "$ROOT/data/run/http-redirect.conf:/etc/nginx/conf.d/http-redirect.conf:ro" \
    -v "$ROOT/data/run/preview-csp.conf:/etc/nginx/conf.d/preview-csp.conf:ro" \
    -v "$ROOT/data/run/funnel-preview.conf:/etc/nginx/conf.d/funnel-preview.conf:ro" \
    -v "$ATELIER_DEPLOY/edge/locations.conf:/etc/nginx/conf.d/default.conf:ro" \
    -v "$ATELIER_DEPLOY/edge/sse.conf:/etc/nginx/conf.d/sse.conf:ro" \
    -v "$ATELIER_DEPLOY/edge/preview.conf:/etc/nginx/conf.d/preview.conf:ro" \
    -v "$ATELIER_DEPLOY/edge/direct.conf:/etc/nginx/conf.d/direct.conf:ro" \
    -v "$ATELIER_DEPLOY/edge/lan.conf:/etc/nginx/conf.d/lan.conf:ro" \
    -v "$ROOT/data/tls:/etc/nginx/tls:ro" \
    -v "$ROOT/data/tls-lan:/etc/nginx/tls-lan:ro" \
    -v "$ROOT/apps/web/dist:/srv/web:ro" \
    -e API_PORT=3026 nginx:1.30.2-alpine >/dev/null
}
# TLS pairs are read at start, so a renewed certificate recreates the container.
container_once demo-atelier-edge run_edge nginx:1.30.2-alpine deploy/edge data/run/edge-secret.conf data/run/lan-zone.conf data/run/http-redirect.conf data/run/preview-csp.conf data/run/funnel-preview.conf data/tls data/tls-lan || true



unit demo-atelier-preview "Atelier preview gate (demo)" "$ROOT/data/run/preview.env" "$ROOT/deploy/preview-gate.mjs" 15 confined
# LAN DNS runs outside the API sandbox and keeps the DNSPod key to itself.
"$ROOT/scripts/lan-dns-setup.sh"
# The GPU host's clip and image services only listen on its loopback; the key
# is restricted to 7860 and 8190. Restarting cuts running generations there, so
# only when the unit changed or the tunnel is down.
H3_UNIT=$HOME/.config/systemd/user/demo-atelier-h3-tunnel.service
H3_OLD=$(cat "$H3_UNIT" 2>/dev/null || true)
cat > "$HOME/.config/systemd/user/demo-atelier-h3-tunnel.service" <<EOF
[Unit]
Description=Atelier H3 tunnel to the GPU host (demo)
After=network-online.target
Wants=network-online.target

[Service]
ConditionPathExists=$ATELIER_SSH_CONFIG
ExecStart=/usr/bin/ssh -F $ATELIER_SSH_CONFIG -N -L 127.0.0.1:17860:127.0.0.1:7860 -L 127.0.0.1:18190:127.0.0.1:8190 -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes $ATELIER_TUNNEL_HOST
Restart=always
RestartSec=5
TimeoutStopSec=5
UMask=0077

[Install]
WantedBy=default.target
EOF
# The API and gate run on the host; they must not regain the docker socket
# (Office conversion goes through Gotenberg instead). Refuse before starting
# anything so a stray bind or DOCKER_HOST cannot slip into production.
assert_confined_units() {
  local bad=0 unit file
  for unit in demo-atelier-api demo-atelier-preview; do
    file="$HOME/.config/systemd/user/$unit.service"
    if grep -qE 'docker\.sock|DOCKER_HOST' "$file"; then
      echo "ERROR: $unit 仍带着 docker.sock/DOCKER_HOST：" >&2
      grep -nE 'docker\.sock|DOCKER_HOST' "$file" >&2
      bad=1
    fi
  done
  [ "$bad" = 0 ] || { echo "拒绝部署：隔离单元不应看到 docker" >&2; exit 1; }
}
assert_confined_units
cat > data/run/preview.env.new <<EOF
GATE_HOSTS=127.0.0.1
GATE_PORT=3024
GATE_PUBLIC_HOST=127.0.0.1
GATE_PUBLIC_PORT=3024
PUBLIC_ENABLED=$PUBLIC_ENABLED
GATE_PATH_HOSTS=$(scripts/preview-sources.sh path-hosts)
GATE_FRAME_ANCESTORS=$(scripts/preview-sources.sh frame-ancestors)
ARTIFACT_ROOT=$ROOT/data/artifacts
PREVIEW_MAP=$ROOT/data/previews.json
PREVIEW_SECRET_FILE=$ROOT/secrets/preview.key
PREVIEW_ORIGINS_FILE=$ATELIER_DEPLOY/preview-sources.json
EOF
mv data/run/preview.env.new data/run/preview.env
chmod 600 data/run/preview.env


# Daily lego renew; the script copies a renewed pair into data/tls and reloads
# nginx. A failed renew leaves the current certificate in place.
cat > "$HOME/.config/systemd/user/demo-atelier-acme-renew.service" <<EOF
[Unit]
Description=Atelier TLS renewal (lego, DNS-01)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=$ROOT/scripts/tls-renew.sh
EOF
cat > "$HOME/.config/systemd/user/demo-atelier-acme-renew.timer" <<EOF
[Unit]
Description=Daily Atelier TLS renewal

[Timer]
OnCalendar=*-*-* 03:17:00
RandomizedDelaySec=1800
Persistent=true

[Install]
WantedBy=timers.target
EOF

# Relay client: stays dormant until the operator drops frp.env.
cat > "$HOME/.config/systemd/user/demo-atelier-frpc.service" <<EOF
[Unit]
Description=Atelier relay client (frpc, demo)
After=network-online.target demo-atelier-edge.service
Wants=network-online.target
ConditionPathExists=$FRP_ENV_FILE

[Service]
ExecStart=$ROOT/scripts/frpc-run.sh
ExecStop=/usr/bin/docker stop demo-atelier-frpc
# The echo needs the tunnel up; the API also re-probes every 5 minutes.
ExecStartPost=-/usr/bin/curl -sf -m 10 -X POST http://127.0.0.1:3026/api/egress/refresh
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF
if [ "$MAGPIE_ACTIVE" = 1 ]; then
"$ROOT/deploy/magpie/smokescreen.sh"
EGRESS_BIN=$ROOT/deploy/magpie/bin/smokescreen
unit_egress() { # <name>
  local name=$1 args
  args=$("$ROOT/deploy/magpie/egress-args.sh" "$name" | tr '\n' ' ')
  cat > "$HOME/.config/systemd/user/demo-atelier-magpie-egress-$name.service" <<EOF3
[Unit]
Description=Atelier zing-magpie egress ($name, demo)
After=network-online.target
Wants=network-online.target

[Service]
Environment=MAGPIE_EGRESS_BIND=$EGRESS_BIND
Environment=MAGPIE_IMAGE_BIND=$EGRESS_BIND
UnsetEnvironment=HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
ExecStart=$EGRESS_BIN $args
Restart=always
RestartSec=2
UMask=0077

[Install]
WantedBy=default.target
EOF3
}
# Flags and ports come from deploy/magpie/egress-args.sh only.
unit_egress user
unit_egress platform
# The image node's image service binds host loopback; copy it to the bridge address.
cat > "$HOME/.config/systemd/user/demo-atelier-magpie-image-forward.service" <<EOF4
[Unit]
Description=Atelier image-node forward for zing-magpie (demo)
After=network-online.target
Wants=network-online.target

[Service]
Environment=MAGPIE_IMAGE_BIND=$EGRESS_BIND
ExecStart=/usr/bin/node $ROOT/deploy/magpie/image-forward.mjs
Restart=always
RestartSec=2
UMask=0077

[Install]
WantedBy=default.target
EOF4
# The gateway is on an internal network; this publishes it on loopback only.
GATEWAY_CONTAINER=${MAGPIE_CONTAINER:-zing-magpie}
GATEWAY_PORT=${MAGPIE_PORT:-3437}
gateway_prefix=$(docker network inspect "${MAGPIE_CONTAINER:-zing-magpie}-egress" -f '{{(index .IPAM.Config 0).Subnet}}')
GATEWAY_IP=${gateway_prefix%.*}.2
cat > "$HOME/.config/systemd/user/demo-atelier-magpie-gateway.service" <<EOF5
[Unit]
Description=Atelier zing-magpie loopback forward (demo)
After=network-online.target
Wants=network-online.target

[Service]
Environment=MAGPIE_GATEWAY_CONTAINER=$GATEWAY_CONTAINER
Environment=MAGPIE_GATEWAY_IP=$GATEWAY_IP
Environment=MAGPIE_GATEWAY_PORT=$GATEWAY_PORT
ExecStart=/usr/bin/node $ROOT/deploy/magpie/gateway-forward.mjs
Restart=always
RestartSec=2
UMask=0077

[Install]
WantedBy=default.target
EOF5
fi
# daemon-reload churns every unit; only changed files make it necessary.
units_now=$(sha256sum "$HOME"/.config/systemd/user/demo-atelier-*.service "$HOME"/.config/systemd/user/demo-atelier-*.timer 2>/dev/null | sha256sum | cut -d' ' -f1)
[ "$(cat data/run/units.sha256 2>/dev/null || true)" = "$units_now" ] || { printf '%s\n' "$units_now" > data/run/units.sha256; systemctl --user daemon-reload; }
systemctl --user enable demo-atelier-api demo-atelier-preview demo-atelier-h3-tunnel.service >/dev/null
[ "$MAGPIE_ACTIVE" = 0 ] || systemctl --user enable demo-atelier-magpie-egress-user.service demo-atelier-magpie-egress-platform.service demo-atelier-magpie-image-forward.service demo-atelier-magpie-gateway.service >/dev/null
if [ "$PUBLIC_ENABLED" = 1 ]; then
  systemctl --user enable demo-atelier-acme-renew.timer demo-atelier-frpc.service >/dev/null
  systemctl --user restart demo-atelier-acme-renew.timer
else
  systemctl --user disable --now demo-atelier-acme-renew.timer demo-atelier-frpc.service >/dev/null 2>&1 || true
fi
# The gate code and its env are the only inputs; a live, unchanged one stays.
preview_now=$(sha256sum deploy/preview-gate.mjs data/run/preview.env | sha256sum | cut -d' ' -f1)
if [ "$(cat data/run/preview-running.sha256 2>/dev/null || true)" = "$preview_now" ] && curl -sf -m 2 http://127.0.0.1:3024/__health >/dev/null 2>&1; then
  :
else
  systemctl --user restart demo-atelier-preview
  printf '%s\n' "$preview_now" > data/run/preview-running.sha256
fi
if [ "$MAGPIE_ACTIVE" = 1 ]; then
user_port=$("$ROOT/deploy/magpie/egress-args.sh" user port)
platform_port=$("$ROOT/deploy/magpie/egress-args.sh" platform port)
addrs=("$EGRESS_BIND:$user_port" "$EGRESS_BIND:$platform_port" "$EGRESS_BIND:18190" "127.0.0.1:$GATEWAY_PORT")
systemctl --user disable --now demo-atelier-magpie-egress.service >/dev/null 2>&1 || true
systemctl --user stop demo-atelier-magpie-egress-user.service demo-atelier-magpie-egress-platform.service demo-atelier-magpie-image-forward.service demo-atelier-magpie-gateway.service >/dev/null 2>&1 || true
pkill -f "^node $ROOT/deploy/magpie/(image|gateway)-forward\.mjs" 2>/dev/null || true
pkill -f "^$ROOT/deploy/magpie/bin/smokescreen( |$)" 2>/dev/null || true
for _ in $(seq 1 30); do pgrep -f "$ROOT/deploy/magpie/(bin/smokescreen|image-forward.mjs|gateway-forward.mjs)" >/dev/null || break; sleep 0.1; done
for addr in "${addrs[@]}"; do
  ss -ltn | grep -q "$addr " && { echo "$addr is already in use" >&2; exit 1; }
done
systemctl --user restart demo-atelier-magpie-egress-user.service demo-atelier-magpie-egress-platform.service demo-atelier-magpie-image-forward.service demo-atelier-magpie-gateway.service
for _ in $(seq 1 50); do
  ss -ltn | grep -q "${addrs[0]} " &&
    ss -ltn | grep -q "${addrs[1]} " &&
    ss -ltn | grep -q "${addrs[2]} " &&
    ss -ltn | grep -q "${addrs[3]} " && break
  sleep 0.1
done
for addr in "${addrs[@]}"; do
  ss -ltn | grep -q "$addr " || { echo "$addr is not listening" >&2; exit 1; }
done
for unit in demo-atelier-magpie-egress-user demo-atelier-magpie-egress-platform demo-atelier-magpie-image-forward demo-atelier-magpie-gateway; do
  systemctl --user is-active --quiet "$unit" || { echo "$unit is not active" >&2; exit 1; }
done
fi
if [ "$H3_OLD" != "$(cat "$H3_UNIT")" ] || ! curl -sf -m 3 http://127.0.0.1:17860/api/health >/dev/null; then
  systemctl --user restart demo-atelier-h3-tunnel.service
fi
for _ in 1 2 3 4 5 6 7 8 9 10; do
  curl -sf -m 3 http://127.0.0.1:17860/api/health >/dev/null && break
  sleep 2
done
curl -sf -m 3 http://127.0.0.1:17860/api/health >/dev/null || echo "WARN: GPU 机的 H3 健康检查没通（17860）" >&2
for _ in 1 2 3 4 5 6 7 8 9 10; do
  curl -sf -m 3 http://127.0.0.1:18190/health >/dev/null && break
  sleep 2
done
curl -sf -m 3 http://127.0.0.1:18190/health >/dev/null || echo "WARN: GPU 机的生图健康检查没通（18190）" >&2

# @atelier/sandbox exports its .ts source and tsc nests the output under
# dist/apps/sandboxd/src, so sandboxd runs from source through tsx.
if [ -f apps/sandboxd/src/index.ts ]; then
  cat > "$HOME/.config/systemd/user/demo-atelier-sandboxd.service" <<UNIT
[Unit]
Description=Atelier sandboxd (demo)
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=$ROOT
EnvironmentFile=$ROOT/data/run/sandboxd.env
ExecStart=/usr/bin/node $ROOT/node_modules/.bin/tsx $ROOT/apps/sandboxd/src/index.ts
Restart=always
RestartSec=2
TimeoutStopSec=30
UMask=0027

[Install]
WantedBy=default.target
UNIT
  units_now=$(sha256sum "$HOME"/.config/systemd/user/demo-atelier-*.service "$HOME"/.config/systemd/user/demo-atelier-*.timer 2>/dev/null | sha256sum | cut -d' ' -f1)
  [ "$(cat data/run/units.sha256 2>/dev/null || true)" = "$units_now" ] || { printf '%s\n' "$units_now" > data/run/units.sha256; systemctl --user daemon-reload; }
  systemctl --user enable demo-atelier-sandboxd >/dev/null
  sandbox_changed=0
  [ "$(cat data/run/sandboxd-running.sha256 2>/dev/null || true)" = "$(cat data/run/build-sandboxd.sha256 2>/dev/null || true)" ] &&
    curl -sf -m 2 http://127.0.0.1:3022/healthz >/dev/null 2>&1 || sandbox_changed=1
  [ "$sandbox_changed" = 0 ] || systemctl --user restart demo-atelier-sandboxd
fi
echo "== sandboxd health"
sok=0
last_health=''
for _ in $(seq 1 1200); do
  last_health=$(curl -s -m 2 http://127.0.0.1:3022/healthz 2>/dev/null || true)
  case "$last_health" in
    # The first runtime check can take minutes on a busy host. The endpoint
    # answers "pending" while it runs; that already proves sandboxd is up.
    *'"status":"ok"'*) sok=1; break ;;
    *'"status":"pending"'*)
      echo "sandboxd is up; first runtime check still pending, continuing" >&2
      sok=1
      break
      ;;
  esac
  sleep 0.2
done
if [ "$sok" != 1 ]; then
  echo "sandboxd did not become healthy; last healthz body: ${last_health:-<empty>}" >&2
  echo "sandboxd did not become healthy; last log lines:" >&2
  systemctl --user status demo-atelier-sandboxd --no-pager -l | tail -20 >&2 || true
  exit 1
fi
printf '%s\n' "$(cat data/run/build-sandboxd.sha256 2>/dev/null || true)" > data/run/sandboxd-running.sha256

echo "== accounts sync"
# The file wins: a password changed behind our back gets put back here, and
# seed's HTTP login then cannot fail on it. The API is still down, so its
# Db() setup cannot race a live server over the same file.
DB_PATH=$ROOT/data/atelier.db node --import tsx scripts/sync-accounts.mjs

[ "$restart_api" = 0 ] || systemctl --user start demo-atelier-api

echo "== health"
ok=0
if [ "$restart_api" = 0 ]; then
  curl -sf -m 2 "http://127.0.0.1:$EDGE_PORT/healthz" >/dev/null 2>&1 && ok=1
else
  for _ in $(seq 1 600); do
    if curl -sf -m 2 "http://127.0.0.1:$EDGE_PORT/healthz" >/dev/null 2>&1; then ok=1; break; fi
    sleep 0.2
  done
fi
if [ "$ok" != 1 ]; then
  echo "API did not become healthy; last log lines:" >&2
  systemctl --user status demo-atelier-api --no-pager -l | tail -20 >&2 || true
  exit 1
fi
printf '%s\n' "$api_state_now" > data/run/api-running.sha256
curl -sf -m 2 http://127.0.0.1:3024/__health >/dev/null
if [ "$PUBLIC_ENABLED" = 1 ] && [ -f "$FRP_ENV_FILE" ]; then
  systemctl --user restart demo-atelier-frpc.service || echo "warn: demo-atelier-frpc 启动失败；API 不受影响" >&2
fi
sok=0
for _ in $(seq 1 150); do
  if curl -sf -m 25 'http://127.0.0.1:3023/search?q=ping&format=json' >/dev/null; then sok=1; break; fi
  sleep 0.2
done
[ "$sok" = 1 ] || echo "warn: searxng slow or down; search-backed tools will retry" >&2
gok=0
for _ in $(seq 1 50); do
  if curl -sf --noproxy '*' -m 2 http://10.203.0.2:3000/health >/dev/null 2>&1; then gok=1; break; fi
  sleep 0.2
done
[ "$gok" = 1 ] || echo "warn: gotenberg slow or down; office previews will fail" >&2

echo "== seed"
# The sample members and files only change with the account list or the script.
seed_now=$(sha256sum scripts/seed.mjs secrets/accounts.txt | sha256sum | cut -d' ' -f1)
if [ "$(cat data/run/seed.sha256 2>/dev/null || true)" = "$seed_now" ]; then
  echo "up to date"
else
  node scripts/seed.mjs
  printf '%s\n' "$seed_now" > data/run/seed.sha256
fi

echo
echo "Atelier: http://atelier.local:$EDGE_PORT (或 http://$ATELIER_HOST_IP:$EDGE_PORT)"
echo "accounts: $ROOT/secrets/accounts.txt"

# Only a full, healthy deploy counts as "these dependencies are live".
sha256sum package-lock.json | cut -d' ' -f1 > data/run/deployed.lock.sha256
git rev-parse HEAD > data/run/deployed.rev 2>/dev/null || true
