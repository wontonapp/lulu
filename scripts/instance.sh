#!/bin/bash
# One throwaway instance for a task: isolated data and ports on this host, the
# real GPU generators through their SSH tunnel, and a health gate before the web
# starts. Not a systemd unit; `down` removes everything it made.
#
#   scripts/instance.sh up a49-mint [--build]
#   scripts/instance.sh status a49-mint
#   scripts/instance.sh down a49-mint
#   scripts/instance.sh snapshot a49-mint [out.db]   # online sqlite backup
#
# The tunnel is reused when it already answers (the demo unit owns the ports);
# otherwise this script starts its own and kills it again on `down`.
set -euo pipefail
umask 077

ROOT=$(cd "$(dirname "$0")/.." && pwd)
PUBLIC_ENABLED_ENV=${PUBLIC_ENABLED-}
. "$ROOT/scripts/local-env.sh"
. "$ROOT/scripts/public-enabled.sh"
PUBLIC_ENABLED=$(resolve_public_enabled 0 "$PUBLIC_ENABLED_ENV") || exit 1
export PUBLIC_ENABLED
need_env ATELIER_DOMAIN ATELIER_MODEL_BASE_URL ATELIER_MODEL ATELIER_GEN_BACKENDS \
  ATELIER_IMAGE_BACKENDS ATELIER_DEFAULTS_DIR ATELIER_POTIONS_DIR ATELIER_PROD_TLS_DIR
RUN_ROOT=${INSTANCE_RUN_ROOT:-$(expand_home "$ATELIER_RUN_ROOT")}
SSH_CONFIG=${INSTANCE_SSH_CONFIG:-$(expand_home "$ATELIER_SSH_CONFIG")}
API_TUNNEL_PORT=17860
IMAGE_TUNNEL_PORT=18190
TUNNEL_HOST=$ATELIER_TUNNEL_HOST
API_TUNNEL=127.0.0.1:$API_TUNNEL_PORT:127.0.0.1:7860
IMAGE_TUNNEL=127.0.0.1:$IMAGE_TUNNEL_PORT:127.0.0.1:8190
EGRESS_IMAGE=ubuntu/squid@sha256:6a097f68bae708cedbabd6188d68c7e2e7a38cedd05a176e1cc0ba29e3bbe029
GOTENBERG_IMAGE=$(cat "$ROOT/deploy/gotenberg/image")
export TMPDIR=${TMPDIR:-$RUN_ROOT/tmp}
mkdir -p "$TMPDIR"

usage() {
  echo "用法：scripts/instance.sh up <名字> [--keep] [--build] | status <名字> | down <名字> | snapshot <名字> [输出文件]" >&2
  exit 2
}

check_name() {
  case "$1" in
    '' | *[!a-z0-9-]*) echo "名字只用小写字母、数字和连字符" >&2; exit 2 ;;
  esac
}

# The instance must not inherit the online stack's addresses: with them the
# sandbox would reach the live site and the online DB through the same proxy.
check_online_env() {
  local var value bad=()
  for var in PREVIEW_PUBLIC_ORIGIN PREVIEW_AGENT_ORIGIN APP_AGENT_ORIGIN APP_ORIGINS SANDBOX_HTTP_PROXY SANDBOX_CONNECTOR_PROXY SANDBOX_NETWORK SANDBOX_NETWORK_SUBNET SANDBOX_NETWORK_GATEWAY ATELIER_API; do
    value=${!var:-}
    [ -n "$value" ] || continue
    case "$value" in
      *:3020* | *:3026* | *:3027* | *atelier.local* | *"$ATELIER_DOMAIN"*) bad+=("$var=$value") ;;
    esac
  done
  if [ ${#bad[@]} -gt 0 ]; then
    echo "这些环境变量指着线上，先 unset 再起实例：" >&2
    printf '  %s\n' "${bad[@]}" >&2
    exit 1
  fi
}

ensure_networks() {
  local sandbox_net=$1 connector_net=$2 out_net=$3 subnet=$4 gateway=$5 office_net=$6 office_gateway=$7
  docker network inspect "$sandbox_net" >/dev/null 2>&1 ||
    docker network create --internal --subnet "$subnet" --gateway "$gateway" "$sandbox_net" >/dev/null
  local connector_subnet="10.231.${subnet#10.230.}"
  local connector_gateway="10.231.${gateway#10.230.}"
  docker network inspect "$connector_net" >/dev/null 2>&1 ||
    docker network create --internal --subnet "$connector_subnet" --gateway "$connector_gateway" "$connector_net" >/dev/null
  docker network inspect "$out_net" >/dev/null 2>&1 || docker network create "$out_net" >/dev/null
  docker network inspect "$office_net" >/dev/null 2>&1 ||
    docker network create --internal --subnet "10.232.${subnet#10.230.}" --gateway "$office_gateway" "$office_net" >/dev/null
}

start_egress() {
  local dir=$1 name=$2 sandbox_net=$3 connector_net=$4 out_net=$5 subnet=$6 egress_ip=$7 connector_ip=$8
  local container=demo-atelier-$name-egress
  docker rm -f "$container" >/dev/null 2>&1 || true
  mkdir -p "$dir/acl"
  printf '# instance has no connector ACLs\n' >"$dir/acl/000-empty.conf"
  printf 'SANDBOX_HTTP_PROXY=http://%s:3128\nSANDBOX_CONNECTOR_PROXY=http://%s:3129\nCONNECTORS_ACL_DIR=%s\n' \
    "$egress_ip" "$connector_ip" "$dir/acl" >"$dir/egress.env"
  sed -e "s|172.30.0.2:3128|$egress_ip:3128|" -e "s|10.202.0.2:3129|$connector_ip:3129|" -e "s|^acl sandbox src .*|acl sandbox src $subnet|" -e "s|^acl connector src .*|acl connector src ${connector_ip%.*}.0/24|" -e "s|^acl api_connector src .*|acl api_connector src ${connector_ip%.*}.1|" "$ROOT/deploy/egress/squid.conf" >"$dir/squid.conf"
  docker run -d --name "$container" --restart no \
    --network "$out_net" --read-only --tmpfs /tmp \
    --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID --cap-add DAC_OVERRIDE \
    --security-opt no-new-privileges \
    -v "$dir/squid.conf:/etc/squid/squid.conf:ro" \
    -v "$dir/acl:/etc/squid/connector-acl:ro" "$EGRESS_IMAGE" >/dev/null
  docker network connect --ip "$egress_ip" "$sandbox_net" "$container" >/dev/null
  docker network connect --ip "$connector_ip" "$connector_net" "$container" >/dev/null
  local tries=0
  until (exec 3<>"/dev/tcp/$egress_ip/3128") 2>/dev/null; do
    tries=$((tries + 1))
    if [ "$tries" -gt 50 ]; then echo "egress 代理没起来，见 $dir/egress.log" >&2; exit 1; fi
    sleep 0.2
  done
}

start_gotenberg() {
  local name=$1 office_net=$2 office_ip=$3
  local container=demo-atelier-$name-gotenberg
  docker rm -f "$container" >/dev/null 2>&1 || true
  docker run -d --name "$container" --restart no --network "$office_net" --ip "$office_ip" \
    --cap-drop ALL --security-opt no-new-privileges --memory 2g --pids-limit 256 --cpus 2 \
    -e API_TIMEOUT=120s -e API_BODY_LIMIT=70MB -e API_DISABLE_DOWNLOAD_FROM=true -e CHROMIUM_DISABLE_ROUTES=true \
    -e LIBREOFFICE_AUTO_START=true -e LIBREOFFICE_MAX_QUEUE_SIZE=8 \
    "$GOTENBERG_IMAGE" >/dev/null
  local tries=0
  until healthy "http://$office_ip:3000/health"; do
    tries=$((tries + 1))
    if [ "$tries" -gt 100 ]; then echo "office 转换服务没起来" >&2; exit 1; fi
    sleep 0.2
  done
}

stop_egress() {
  local name=$1 sandbox_net=$2 connector_net=$3 out_net=$4 office_net=$5
  local failed=0 container net
  for container in "demo-atelier-$name-egress" "demo-atelier-$name-gotenberg"; do
    if docker inspect "$container" >/dev/null 2>&1 && ! docker rm -f "$container" >/dev/null 2>&1; then
      echo "删不掉容器 $container" >&2
      failed=1
    fi
  done
  for net in "$sandbox_net" "$connector_net" "$out_net" "$office_net"; do
    if docker network inspect "$net" >/dev/null 2>&1 && ! docker network rm "$net" >/dev/null 2>&1; then
      echo "删不掉网络 $net" >&2
      failed=1
    fi
  done
  return "$failed"
}

healthy() {
  curl -sf -m 3 --noproxy '*' "$1" >/dev/null 2>&1
}

# A freed instance can leave its networks behind; the next one on that block
# would fail to create its own.
subnet_taken() {
  docker network ls -q 2>/dev/null | xargs -r docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null | grep -qF "$1"
}

# Five free ports: api, web, preview, preview-gate public, sandboxd.
pick_ports() {
  local api=3316 offset
  while [ "$api" -lt 3548 ]; do
    if subnet_taken "10.230.$((api - 3300)).0/24" || subnet_taken "10.232.$((api - 3300)).0/24"; then
      api=$((api + 2))
      continue
    fi
    for offset in 0 1 2 3 4; do
      if ss -ltn "sport = :$((api + offset))" | grep -q LISTEN; then
        api=$((api + 2))
        continue 2
      fi
    done
    echo "$api"
    return
  done
  echo "3311-3550 没有连续五个空闲端口" >&2
  exit 1
}

start_tunnel() {
  local dir=$1 forwards=()
  healthy "http://127.0.0.1:$API_TUNNEL_PORT/api/health" || forwards+=(-L "$API_TUNNEL")
  healthy "http://127.0.0.1:$IMAGE_TUNNEL_PORT/health" || forwards+=(-L "$IMAGE_TUNNEL")
  if [ ${#forwards[@]} -eq 0 ]; then
    echo "tunnel already up"
    return
  fi
  [ -f "$SSH_CONFIG" ] || { echo "缺 SSH 配置 $SSH_CONFIG" >&2; exit 1; }
  /usr/bin/ssh -F "$SSH_CONFIG" -N "${forwards[@]}" \
    -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes \
    "$TUNNEL_HOST" >"$dir/tunnel.log" 2>&1 &
  echo $! >"$dir/tunnel.pid"
}

wait_tunnel() {
  local tries=0
  while [ "$tries" -lt 20 ]; do
    if healthy "http://127.0.0.1:$API_TUNNEL_PORT/api/health" && healthy "http://127.0.0.1:$IMAGE_TUNNEL_PORT/health"; then
      return 0
    fi
    tries=$((tries + 1))
    sleep 1
  done
  return 1
}

start_preview() {
  local dir=$1 preview=$2 public=$3 gateway=$4
  GATE_HOSTS=127.0.0.1 GATE_PORT=$preview GATE_PUBLIC_HOST=0.0.0.0 GATE_PUBLIC_PORT=$public PUBLIC_ENABLED=$PUBLIC_ENABLED \
    GATE_PATH_HOSTS=127.0.0.1,localhost,$gateway \
    ARTIFACT_ROOT=$dir/data/artifacts PREVIEW_MAP=$dir/data/previews.json \
    PREVIEW_ORIGINS_FILE=$dir/sources.json PREVIEW_SECRET_FILE=$dir/preview.key \
    node "$ROOT/deploy/preview-gate.mjs" >>"$dir/preview.log" 2>&1 &
  echo $! >"$dir/preview.pid"
}

start_sandboxd() {
  local dir=$1 port=$2 sandbox_net=$3 subnet=$4 gateway=$5 proxy=$6
  (
    cd "$ROOT/apps/sandboxd"
    SANDBOXD_PORT=$port SANDBOXD_KEY_FILE=$dir/exec.key STORAGE_ROOT=$dir/data/storage \
      SANDBOX_NETWORK=$sandbox_net SANDBOX_NETWORK_SUBNET=$subnet SANDBOX_NETWORK_GATEWAY=$gateway SANDBOX_HTTP_PROXY=$proxy \
      EGRESS_CONTAINER=demo-atelier-$(cat "$dir/name")-egress \
      CONNECTOR_NETWORK=demo-atelier-connector-$(cat "$dir/name") \
      EGRESS_CONTAINER=demo-atelier-$(cat "$dir/name")-egress \
      CONNECTOR_NETWORK=demo-atelier-connector-$(cat "$dir/name") \
      MIRAGE_STATE_DIR=$dir/data/mirage SANDBOX_SWEEP=0 WARM_L1=0 WARM_L2=0 exec "$ROOT/node_modules/.bin/tsx" src/index.ts
  ) >>"$dir/sandboxd.log" 2>&1 &
  echo $! >"$dir/sandboxd.pid"
  local tries=0
  until healthy "http://127.0.0.1:$port/healthz"; do
    tries=$((tries + 1))
    if [ "$tries" -gt 40 ] || ! kill -0 "$(cat "$dir/sandboxd.pid")" 2>/dev/null; then
      echo "sandboxd 没起来，见 $dir/sandboxd.log" >&2
      exit 1
    fi
    sleep 1
  done
}

build() {
  echo "== build"
  (cd "$ROOT" && nice -n 19 npm run build -w @cellar/shared -w @atelier/storage -w @cellar/api -w @cellar/web >"$1/build.log" 2>&1) ||
    { echo "构建失败，见 $1/build.log" >&2; exit 1; }
}

# --keep reuses last run's ports, but only if they still point at this instance;
# a free port is fine, somebody else's is not.
reuse_ports() {
  local pair port pidfile pid
  for pair in "$@"; do
    port=${pair%%:*}
    pidfile=${pair#*:}
    ss -ltnH "sport = :$port" | grep -q . || continue
    if [ ! -s "$pidfile" ]; then
      echo "端口 $port 已被别人占用（没有 pid 记录），先 down 再起" >&2
      return 1
    fi
    pid=$(cat "$pidfile")
    if ! kill -0 "$pid" 2>/dev/null || ! ss -ltnpH "sport = :$port" | grep -q "pid=$pid,"; then
      echo "端口 $port 不是这个实例的（监听进程和 pid 文件对不上），先 down 再起" >&2
      return 1
    fi
  done
}

up() {
  local name=$1
  check_online_env
  shift
  local keep=0 build_first=0 flag
  for flag in "$@"; do
    case "$flag" in
      --keep) keep=1 ;;
      --build) build_first=1 ;;
      *) usage ;;
    esac
  done
  local dir=$RUN_ROOT/$name-run
  if [ -f "$dir/api.pid" ] && kill -0 "$(cat "$dir/api.pid")" 2>/dev/null; then
    echo "已经在跑：$dir（先 down）" >&2
    exit 1
  fi
  local api web preview gate_public sandboxd office_ip office_net office_gateway sandbox_net connector_net out_net subnet gateway egress_ip connector_ip proxy
  if [ "$keep" = 1 ] && [ -f "$dir/api.port" ]; then
    api=$(cat "$dir/api.port")
    web=$(cat "$dir/web.port")
    preview=$((api + 2))
    gate_public=$((api + 3))
    sandboxd=$((api + 4))
    reuse_ports "$api:$dir/api.pid" "$web:$dir/web.pid" "$preview:$dir/preview.pid" "$gate_public:$dir/preview.pid" "$sandboxd:$dir/sandboxd.pid" || exit 1
  else
    rm -rf "$dir"
    mkdir -p "$dir/data/mint" "$dir/data/storage" "$dir/data/artifacts" "$dir/data/tls"
    api=$(pick_ports)
    web=$((api + 1))
    preview=$((api + 2))
    gate_public=$((api + 3))
    sandboxd=$((api + 4))
    echo "$name" >"$dir/name"
    echo "$api" >"$dir/api.port"
    echo "$web" >"$dir/web.port"
    openssl rand -hex 24 >"$dir/session.key"
    openssl rand -hex 24 >"$dir/preview.key"
    openssl rand -hex 24 >"$dir/api.key"
    openssl rand -hex 24 >"$dir/exec.key"
    openssl rand -hex 12 >"$dir/admin-password"
    openssl rand -base64 32 >"$dir/connectors.key"
  fi
  # `--keep` may reuse a directory from before localhost was an entry.
  printf '{"parents":[{"parent":"http://127.0.0.1:%s","preview":"http://127.0.0.1:%s"},{"parent":"http://localhost:%s","preview":"http://localhost:%s"}],"patterns":[]}\n' "$web" "$preview" "$web" "$preview" >"$dir/sources.json"
  export PREVIEW_ORIGINS_FILE=$dir/sources.json
  local octet=$((api - 3300))
  subnet=10.230.$octet.0/24
  gateway=10.230.$octet.1
  egress_ip=10.230.$octet.2
  connector_ip=10.231.$octet.3
  sandbox_net=demo-atelier-sandbox-$name
  connector_net=demo-atelier-connector-$name
  out_net=demo-atelier-$name-net
  office_net=demo-atelier-office-$name
  office_ip=10.232.$octet.2
  office_gateway=10.232.$octet.1
  proxy=http://$egress_ip:3128

  trap 'stop_pid "$dir/api.pid"; stop_pid "$dir/sandboxd.pid"; stop_pid "$dir/preview.pid"; stop_pid "$dir/web.pid"; stop_pid "$dir/tunnel.pid"; stop_egress "$name" "$sandbox_net" "$connector_net" "$out_net" "$office_net"' ERR
  [ "$build_first" = 1 ] && build "$dir"

  echo "== egress $subnet"
  ensure_networks "$sandbox_net" "$connector_net" "$out_net" "$subnet" "$gateway" "$office_net" "$office_gateway"
  start_egress "$dir" "$name" "$sandbox_net" "$connector_net" "$out_net" "$subnet" "$egress_ip" "$connector_ip"

  echo "== preview"
  start_preview "$dir" "$preview" "$gate_public" "$gateway"


  echo "== tunnel"
  start_tunnel "$dir"
  if ! wait_tunnel; then
    echo "GPU 机的隧道没接通（17860/18190 的健康检查失败）" >&2
    [ -f "$dir/tunnel.pid" ] && kill "$(cat "$dir/tunnel.pid")" 2>/dev/null || true
    exit 1
  fi

  echo "== sandboxd"
  start_sandboxd "$dir" "$sandboxd" "$sandbox_net" "$subnet" "$gateway" "$proxy"

  echo "== office"
  start_gotenberg "$name" "$office_net" "$office_ip"

  echo "== api"
  local dns_cred=0
  [ -f "$ATELIER_DNS_ENV" ] && dns_cred=1
  (
    cd "$ROOT/apps/api"
    export NODE_ENV=production DEV_EDGE=1 HOST=127.0.0.1 PORT=$api
    export DATA_DIR=$dir/data DB_PATH=$dir/data/atelier.db
    export STORAGE_ROOT=$dir/data/storage ARTIFACTS_DIR=$dir/data/artifacts MINT_MEDIA_DIR=$dir/data/mint
    export SESSION_SECRET PREVIEW_SECRET API_KEY
    SESSION_SECRET=$(cat "$dir/session.key")
    PREVIEW_SECRET=$(cat "$dir/preview.key")
    API_KEY=$(cat "$dir/api.key")
    export ATELIER_ADMIN_PASSWORD_FILE=$dir/admin-password
    set -a
    # shellcheck disable=SC1091
    . "$dir/egress.env"
    set +a
    export CONNECTORS_KEY_FILE=$dir/connectors.key
    export EXEC_LOCAL_FALLBACK=1 EXEC_PROBE_MS=1000 EXEC_URL=http://127.0.0.1:$sandboxd
    export OFFICE_URL=http://$office_ip:3000
    export SANDBOXD_KEY_FILE=$dir/exec.key PREVIEW_AGENT_ORIGIN=http://$gateway:$gate_public PREVIEW_PUBLIC_ORIGIN=http://127.0.0.1:$web
    # A phone reaches the dev web by the host IP; its POSTs carry that Origin.
    # `ip` may be missing or offline; local.env already knows the address.
    host_ip=${ATELIER_HOST_IP:-$(ip route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)}
    export APP_ORIGINS=${APP_ORIGINS:-http://127.0.0.1:$web${host_ip:+ http://$host_ip:$web}}
    # A test can point the API at the repository list (funnel entry and the
    # like); the gate keeps its own instance list.
    export PREVIEW_ORIGINS_FILE=${PREVIEW_ORIGINS_FILE:-$dir/sources.json} PREVIEW_HTTP_PORT=$preview PREVIEW_MAP=$dir/data/previews.json
    export MODEL_KEY_FILE=${MODEL_KEY_FILE:-$(expand_home "$ATELIER_MODEL_KEY_FILE")}
    magpie_ready=0
    if [ -n "${ZING_GATEWAY:-}" ] && docker network inspect "${MAGPIE_CONTAINER:-zing-magpie}-egress" >/dev/null 2>&1; then
      magpie_ready=1
      export MODEL_ADMIN_KEY_FILE=${MODEL_ADMIN_KEY_FILE:-$(expand_home "${ATELIER_MODEL_ADMIN_KEY_FILE:-$ATELIER_CONFIG_DIR/zing-magpie-admin.key}")}
      MAGPIE_EGRESS_BIND=$(docker network inspect "${MAGPIE_CONTAINER:-zing-magpie}-egress" -f '{{(index .IPAM.Config 0).Gateway}}')
      export MAGPIE_EGRESS_BIND
      MAGPIE_EGRESS_URL=$("$ROOT/deploy/magpie/egress-args.sh" user url)
      export MAGPIE_EGRESS_URL
    else
      export MODEL_ADMIN_KEY_FILE=
    fi
    gateway=${ZING_GATEWAY:-http://127.0.0.1:3437}
    export MODEL_BASE_URL=${MODEL_BASE_URL:-$ATELIER_MODEL_BASE_URL} MODEL=${MODEL:-$ATELIER_MODEL} MODEL_TIMEOUT_MS=180000
    export ZING_IMAGE_MODEL=${ZING_IMAGE_MODEL:-image/minimax-h3-image} ZING_IMAGE_HEALTH=${ZING_IMAGE_HEALTH:-http://127.0.0.1:18190/health}
    export ZING_DEFAULTS_DIR=${ZING_DEFAULTS_DIR:-$(expand_home "$ATELIER_DEFAULTS_DIR")}
    export ZING_DEFAULT_POTIONS_DIR=${ZING_DEFAULT_POTIONS_DIR:-$(expand_home "$ATELIER_POTIONS_DIR")}
    export ZING_GEN_BACKENDS=${ZING_GEN_BACKENDS:-$ATELIER_GEN_BACKENDS}
    image_default=$ATELIER_IMAGE_BACKENDS
    if [ -z "${ZING_IMAGE_BACKENDS:-}" ] && [ "$magpie_ready" = 1 ]; then
      image_default=$(ATELIER_IMAGE_BACKENDS="$ATELIER_IMAGE_BACKENDS" IMAGE_BASE_URL="$gateway" IMAGE_KEY_FILE="$MODEL_KEY_FILE" IMAGE_MODEL="$ZING_IMAGE_MODEL" IMAGE_HEALTH="$ZING_IMAGE_HEALTH" node "$ROOT/deploy/magpie/image-backends.mjs")
    fi
    export ZING_IMAGE_BACKENDS=${ZING_IMAGE_BACKENDS:-$image_default}
    export SEARXNG_URL=http://127.0.0.1:3023 FETCH_ALLOWED_NETS=
    export PUBLIC_DNS_CRED_PRESENT=$dns_cred
    local cert=${PUBLIC_ECHO_CERT:-$ROOT/data/tls/fullchain.pem}
    [ -f "$cert" ] || cert=$(expand_home "$ATELIER_PROD_TLS_DIR")/fullchain.pem
    export PUBLIC_ECHO_CERT=$cert
    export NO_PROXY=127.0.0.1,localhost,::1,$office_ip
    [ -n "${WECHAT_ILINK_BASE_URL:-}" ] && export WECHAT_ILINK_BASE_URL WECHAT_MEDIA_LOOPBACK=1
    [ -n "${ATELIER_FEISHU_APP_ID:-}" ] && export FEISHU_APP_ID=$ATELIER_FEISHU_APP_ID FEISHU_APP_SECRET=${ATELIER_FEISHU_APP_SECRET:-}
    [ -n "${ATELIER_WECOM_BOT_ID:-}" ] && export WECOM_BOT_ID=$ATELIER_WECOM_BOT_ID WECOM_BOT_SECRET=${ATELIER_WECOM_BOT_SECRET:-}
    exec node dist/index.js
  ) >"$dir/api.log" 2>&1 &
  echo $! >"$dir/api.pid"

  echo "== web"
  (cd "$ROOT/apps/web" && ATELIER_API="http://127.0.0.1:$api" PUBLIC_ENABLED=$PUBLIC_ENABLED exec "$ROOT/node_modules/.bin/vite" --port "$web" --strictPort --bypass-lock --host 127.0.0.1) >"$dir/web.log" 2>&1 &
  echo $! >"$dir/web.pid"
  local tries=0
  until healthy "http://127.0.0.1:$api/healthz" && healthy "http://127.0.0.1:$web/" && healthy "http://127.0.0.1:$preview/__health"; do
    tries=$((tries + 1))
    if [ "$tries" -gt 60 ] || ! kill -0 "$(cat "$dir/api.pid")" 2>/dev/null; then
      echo "API 或预览闸没起来，见 $dir/api.log、$dir/preview.log" >&2
      exit 1
    fi
    sleep 1
  done

  echo "实例就绪：http://127.0.0.1:$web （API $api，预览 $preview）"
  echo "数据 $dir/data；预览闸 $preview；管理员密码文件 $dir/admin-password"
  echo "GPU：$(curl -s -m 3 --noproxy '*' "http://127.0.0.1:$API_TUNNEL_PORT/api/health")"
  echo "生图：$(curl -s -m 3 --noproxy '*' "http://127.0.0.1:$IMAGE_TUNNEL_PORT/health")"
  trap - ERR
}

# Sandboxd's own shutdown leaves paused sandboxes behind; a paused container
# also keeps its networks from being removed. Root matches come from the exact
# instance label or an exact network id, never a name prefix.
remove_sandboxes() {
  local name=$1 sandbox_net=$2 connector_net=$3
  local failed=0 ids net net_id id cname paused
  ids=$({
    docker ps -aq --filter "label=demo-atelier.instance=$name" || true
    for net in "$sandbox_net" "$connector_net"; do
      net_id=$(docker network inspect -f '{{.Id}}' "$net" 2>/dev/null) || net_id=''
      if [ -n "$net_id" ]; then docker ps -aq --filter "network=$net_id" || true; fi
    done
  } | sort -u)
  while read -r id; do
    [ -n "$id" ] || continue
    cname=$(docker inspect -f '{{.Name}}' "$id" 2>/dev/null || true)
    paused=$(docker inspect -f '{{.State.Paused}}' "$id" 2>/dev/null || true)
    if [ "$paused" = "true" ]; then
      if ! docker unpause "$id" >/dev/null 2>&1; then
        echo "unpause 失败 ${cname:-$id}，继续强删" >&2
      fi
    fi
    if ! docker rm -f "$id" >/dev/null 2>&1 && docker inspect "$id" >/dev/null 2>&1; then
      echo "删不掉容器 ${cname:-$id}" >&2
      failed=1
    fi
  done <<<"$ids"
  return "$failed"
}

stop_pid() {
  local file=$1
  [ -f "$file" ] || return 0
  local pid
  pid=$(cat "$file")
  if kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || return 0; sleep 0.2; done
    kill -9 "$pid" 2>/dev/null || true
  fi
}

down() {
  local name=$1
  local dir=$RUN_ROOT/$name-run
  [ -d "$dir" ] || { echo "没有实例 $name" >&2; exit 1; }
  if ! docker info >/dev/null 2>&1; then
    echo "连不上 Docker，保留 $dir，恢复后再 down" >&2
    exit 1
  fi
  local api octet
  api=$(cat "$dir/api.port")
  octet=$((api - 3300))
  local sandbox_net=demo-atelier-sandbox-$name connector_net=demo-atelier-connector-$name out_net=demo-atelier-$name-net office_net=demo-atelier-office-$name
  local failed=0
  # API first so it stops calling, then sandboxd so it removes its containers.
  stop_pid "$dir/api.pid"
  stop_pid "$dir/sandboxd.pid"
  remove_sandboxes "$name" "$sandbox_net" "$connector_net" || failed=1
  stop_pid "$dir/preview.pid"
  stop_pid "$dir/web.pid"
  stop_pid "$dir/tunnel.pid"
  for _ in $(seq 1 20); do
    [ -z "$(docker ps -q --filter "network=$sandbox_net" 2>/dev/null)" ] && break
    sleep 0.5
  done
  stop_egress "$name" "$sandbox_net" "$connector_net" "$out_net" "$office_net" || failed=1
  if [ "$failed" -ne 0 ]; then
    echo "有容器或网络没删掉，保留 $dir，可以再跑一次 down" >&2
    exit 1
  fi
  rm -rf "$dir"
  echo "已停掉 $name 并删掉 $dir"
}

# SQLite's backup API copies a consistent database (WAL included) while the
# instance keeps writing; a plain copy of data/ is not safe.
snapshot() {
  local name=$1 out=${2:-}
  local dir=$RUN_ROOT/$name-run
  [ -f "$dir/data/atelier.db" ] || { echo "实例 $name 没有数据库" >&2; exit 1; }
  if [ -z "$out" ]; then
    mkdir -p "$dir/snapshots"
    out=$dir/snapshots/atelier-$(date +%Y%m%d-%H%M%S).db
  else
    mkdir -p "$(dirname "$out")"
  fi
  sqlite3 "$dir/data/atelier.db" ".backup '$out'" || { echo "备份失败" >&2; exit 1; }
  [ "$(sqlite3 "$out" 'PRAGMA integrity_check;')" = ok ] || { echo "备份完整性检查失败：$out" >&2; exit 1; }
  echo "快照：$out"
}

status() {
  local dir=$RUN_ROOT/$1-run
  [ -d "$dir" ] || { echo "没有实例 $1" >&2; exit 1; }
  local api
  api=$(cat "$dir/api.port")
  echo "Office http://10.232.$((api - 3300)).2:3000"
  echo "API http://127.0.0.1:$api pid $(cat "$dir/api.pid" 2>/dev/null || echo -)"
  echo "Web http://127.0.0.1:$(cat "$dir/web.port") pid $(cat "$dir/web.pid" 2>/dev/null || echo -)"
  healthy "http://127.0.0.1:$api/healthz" && echo "API 健康" || echo "API 不健康"
  healthy "http://127.0.0.1:$API_TUNNEL_PORT/api/health" && echo "GPU 在线" || echo "GPU 离线"
  healthy "http://127.0.0.1:$IMAGE_TUNNEL_PORT/health" && echo "生图在线" || echo "生图离线"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  command=${1:-}
  [ "$#" -ge 2 ] || usage
  check_name "$2"
  case "$command" in
    up) up "$2" "${@:3}" ;;
    down) down "$2" ;;
    status) status "$2" ;;
    snapshot) snapshot "$2" "${3:-}" ;;
    public) printf '%s\n' "$PUBLIC_ENABLED" ;;
    *) usage ;;
  esac
fi
