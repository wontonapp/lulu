#!/bin/bash
# Local stand-in for the public relay: frps + frpc + a second edge and API on
# test ports, all on loopback. Proves the chain before the operator configures
# the real relay. The production listeners keep their ports.
#
#   e2e/relay-sim.sh up    start frps, test edge (18020/18443) and API (3126)
#   e2e/relay-sim.sh down
#
# Relayed requests from 127.0.0.1 look like the office (the learned egress IP);
# add `curl --interface 127.0.0.2` to look public.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
WORK=${RELAY_SIM_DIR:-/tmp/a24-relay}
FRPS_IMAGE=fatedier/frps@sha256:$(docker image inspect fatedier/frps:v0.72.0 --format '{{index .RepoDigests 0}}' | cut -d@ -f2 | cut -d: -f2)
FRPC_IMAGE=fatedier/frpc@sha256:$(docker image inspect fatedier/frpc:v0.72.0 --format '{{index .RepoDigests 0}}' | cut -d@ -f2 | cut -d: -f2)
FRPS_PORT=17000
VHOST_HTTP=17080
VHOST_HTTPS=17443
TOKEN=relay-sim-token

down() {
  docker rm -f a24-frpc a24-frps a24-edge-test >/dev/null 2>&1 || true
  [ -f "$WORK/api.pid" ] && kill "$(cat "$WORK/api.pid")" 2>/dev/null || true
  [ -f "$WORK/preview.pid" ] && kill "$(cat "$WORK/preview.pid")" 2>/dev/null || true
  # Stale pid files from interrupted runs: free the ports by owner.
  for port in 3126 1324; do
    for pid in $(ss -ltnp 2>/dev/null | sed -n "s/.*:$port .*pid=\([0-9]*\).*/\1/p"); do kill "$pid" 2>/dev/null || true; done
  done
  rm -f "$WORK/api.pid" "$WORK/preview.pid"
}

up() {
  down
  mkdir -p "$WORK/acme" "$WORK/api"
  [ -s "$WORK/api/preview.secret" ] || printf 'sim-preview-secret-0123456789' > "$WORK/api/preview.secret"
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=z.atelier.test' \
    -addext 'subjectAltName=DNS:z.atelier.test,DNS:zing.atelier.test,DNS:page.atelier.test' \
    -keyout "$WORK/privkey.pem" -out "$WORK/fullchain.pem" 2>/dev/null
  chmod 644 "$WORK/privkey.pem" "$WORK/fullchain.pem"
  openssl rand -hex 24 > "$WORK/edge.key"
  printf 'map $host $zing_edge { default "%s"; }\n' "$(cat "$WORK/edge.key")" > "$WORK/edge-secret.conf"
  printf 'geo $remote_is_office {\n default 0;\n 127.0.0.1/32 1;\n}\ngeo $remote_is_local {\n default 0;\n}\n' > "$WORK/lan-zone.conf"

  sed -e 's/listen 80 /listen 18080 /' -e 's/listen 443 ssl/listen 18443 ssl/' \
    -e 's/listen 127\.0\.0\.1:3080 /listen 127.0.0.1:13080 /' \
    -e 's/listen 127\.0\.0\.1:3443 /listen 127.0.0.1:13443 /' \
    -e 's/listen 127\.0\.0\.1:3040 /listen 127.0.0.1:13040 /' \
    -e 's/listen 127\.0\.0\.1:3041 /listen 127.0.0.1:13041 /' \
    -e 's/listen 3020 default_server/listen 18020 default_server/' \
    -e 's/listen 3025 ssl/listen 18025 ssl/' \
    -e 's/listen 3027 default_server/listen 13027 default_server/' \
    "$ROOT/deploy/edge/nginx.conf" > "$WORK/nginx.conf"
  # Point the API proxy at the test API instead of the production one.
  sed -i 's/127\.0\.0\.1:3026/127.0.0.1:3126/g' "$WORK/nginx.conf"
  sed 's/127\.0\.0\.1:3026/127.0.0.1:3126/g' "$ROOT/deploy/edge/locations.conf" > "$WORK/locations.conf"
  sed 's/127\.0\.0\.1:3024/127.0.0.1:1324/g' "$ROOT/deploy/edge/preview.conf" > "$WORK/preview.conf"
  sed 's/127\.0\.0\.1:3026/127.0.0.1:3126/g' "$ROOT/deploy/edge/direct.conf" > "$WORK/direct.conf"
  sed 's/listen 443 /listen 18453 /' "$ROOT/deploy/edge/lan.conf" > "$WORK/lan.conf"
  printf 'return 301 https://$tls_host$request_uri;\n' > "$WORK/http-redirect.conf"
  printf 'add_header Content-Security-Policy "%s" always;\n' "$(bash "$ROOT/scripts/preview-sources.sh" csp)" > "$WORK/preview-csp.conf"
  printf 'set $zing_preview %s;\n' "$(bash "$ROOT/scripts/preview-sources.sh" funnel)" > "$WORK/funnel-preview.conf"

  cat > "$WORK/frps.toml" <<EOF
bindAddr = "127.0.0.1"
bindPort = $FRPS_PORT
auth.method = "token"
auth.token = "$TOKEN"
vhostHTTPPort = $VHOST_HTTP
vhostHTTPSPort = $VHOST_HTTPS
transport.tls.certFile = "/etc/frp/cert.pem"
transport.tls.keyFile = "/etc/frp/key.pem"
EOF
  cat > "$WORK/frpc.env" <<EOF
FRP_SERVER_ADDR=127.0.0.1
FRP_SERVER_PORT=$FRPS_PORT
FRP_TOKEN=$TOKEN
FRP_SERVER_NAME=zing.atelier.test
EOF

  printf 'GATE_HOSTS=127.0.0.1\nGATE_PORT=1324\nGATE_PUBLIC_HOST=0.0.0.0\nGATE_PUBLIC_PORT=1324\nGATE_PATH_HOSTS=127.0.0.1,localhost,z.atelier.test,zing.atelier.test,page.atelier.test,lan.page.atelier.test\nGATE_FRAME_ANCESTORS=\"http://127.0.0.1:18020 https://z.atelier.test:17443 https://zing.atelier.test:17443\"\nAPI_URL=http://127.0.0.1:3126\nARTIFACT_ROOT=$WORK/api/artifacts\nPREVIEW_SECRET_FILE=$WORK/api/preview.secret
PREVIEW_MAP=$WORK/api/previews.json\nPREVIEW_SECRET_FILE=$WORK/api/preview.secret\nPREVIEW_TTL=3600\n' > "$WORK/preview.env"
  sed -e 's/localPort = 3443/localPort = 13443/' -e 's/localPort = 3080/localPort = 13080/' \
    "$ROOT/deploy/frp/frpc.toml" > "$WORK/frpc.toml"
  cat > "$WORK/api.env" <<EOF
NODE_ENV=production
HOST=127.0.0.1
PORT=3126
TRUST_PROXY=1
LOG_LEVEL=error
DATA_DIR=$WORK/api
DB_PATH=$WORK/api/test.db
STORAGE_ROOT=$WORK/api/storage
ARTIFACTS_DIR=$WORK/api/artifacts
PREVIEW_SECRET_FILE=$WORK/api/preview.secret
PREVIEW_MAP=$WORK/api/previews.json
PREVIEW_PUBLIC_ORIGIN=http://127.0.0.1:18020
SESSION_SECRET=relay-sim-session
API_KEY=relay-sim-ops-key-0123
EXEC_URL=http://127.0.0.1:3022
EXEC_TOKEN=relay-sim
EXEC_LOCAL_FALLBACK=0
MODEL_API_KEY=x
MODEL=group/main
MODEL_BASE_URL=http://127.0.0.1:9/v1
PUBLIC_ECHO_URL=https://zing.atelier.test:$VHOST_HTTPS/__zing/whoami
PUBLIC_ECHO_RESOLVE=127.0.0.1
PUBLIC_ECHO_CERT=$WORK/fullchain.pem
EDGE_SECRET_FILE=$WORK/edge.key
OFFICE_LOOPBACK=1
PUBLIC_ENABLED=1
EOF
  chmod 600 "$WORK/api.env"

  docker run -d --name a24-edge-test --network host --read-only \
    --tmpfs /tmp --tmpfs /var/cache/nginx \
    -v "$WORK:/etc/nginx/tls:ro" \
    -v "$WORK:/etc/nginx/tls-lan:ro" \
    -v "$WORK/nginx.conf:/etc/nginx/nginx.conf:ro" \
    -v "$WORK/http-redirect.conf:/etc/nginx/conf.d/http-redirect.conf:ro" \
    -v "$WORK/locations.conf:/etc/nginx/conf.d/default.conf:ro" \
    -v "$WORK/direct.conf:/etc/nginx/conf.d/direct.conf:ro" \
    -v "$WORK/lan.conf:/etc/nginx/conf.d/lan.conf:ro" \
    -v "$WORK/preview.conf:/etc/nginx/conf.d/preview.conf:ro" \
    -v "$WORK/edge-secret.conf:/etc/nginx/conf.d/edge-secret.conf:ro" \
    -v "$WORK/preview-csp.conf:/etc/nginx/conf.d/preview-csp.conf:ro" \
    -v "$WORK/funnel-preview.conf:/etc/nginx/conf.d/funnel-preview.conf:ro" \
    -v "$WORK/lan-zone.conf:/etc/nginx/conf.d/lan-zone.conf:ro" \
    -v "$WORK/acme:/srv/acme:ro" \
    -v "$ROOT/apps/web/dist:/srv/web:ro" \
    nginx:1.30.2-alpine >/dev/null

  docker run -d --name a24-frps --network host \
    -v "$WORK/frps.toml:/etc/frp/frps.toml:ro" \
    -v "$WORK/fullchain.pem:/etc/frp/cert.pem:ro" \
    -v "$WORK/privkey.pem:/etc/frp/key.pem:ro" \
    "$FRPS_IMAGE" -c /etc/frp/frps.toml >/dev/null
  for _ in $(seq 1 30); do
    docker logs a24-frps 2>&1 | grep -q "frps started successfully" && break
    sleep 0.5
  done

  docker run -d --name a24-frpc --network host \
    --env-file "$WORK/frpc.env" \
    -v "$WORK/frpc.toml:/etc/frp/frpc.toml:ro" \
    -v "$WORK/fullchain.pem:/etc/frp/frps-ca.pem:ro" \
    "$FRPC_IMAGE" -c /etc/frp/frpc.toml >/dev/null
  for _ in $(seq 1 40); do
    docker logs a24-frps 2>&1 | grep -q "start proxy success" && break
    sleep 0.5
  done

  set -a
  . "$WORK/api.env"
  set +a
  node "$ROOT/apps/api/dist/index.js" > "$WORK/api.log" 2>&1 &
  echo $! > "$WORK/api.pid"
  for _ in $(seq 1 120); do
    curl -sf -m 1 http://127.0.0.1:3126/healthz >/dev/null 2>&1 && break
    sleep 0.5
  done

    set -a
  . "$WORK/preview.env"
  set +a
  node "$ROOT/deploy/preview-gate.mjs" > "$WORK/preview.log" 2>&1 &
  echo $! > "$WORK/preview.pid"

  # Learn the egress IP through the tunnel before any visitor arrives.
  local ip=''
  for _ in $(seq 1 20); do
    ip=$(curl -sf -m 2 -X POST http://127.0.0.1:3126/api/egress/refresh | sed -n 's/.*"egressIp":"\([^"]*\)".*/\1/p')
    [ "$ip" = "127.0.0.1" ] && break
    sleep 0.5
  done
  echo "sim relay on 127.0.0.1:$VHOST_HTTPS (https) / :$VHOST_HTTP (http); lan edge 18443/18020; egress=$ip"
}

egress() {
  local ip=$1
  kill "$(cat "$WORK/api.pid")" 2>/dev/null || true
  sleep 0.5
  sed -i '/^PUBLIC_EGRESS_OVERRIDE=/d' "$WORK/api.env"
  if [ -n "$ip" ]; then printf 'PUBLIC_EGRESS_OVERRIDE=%s\n' "$ip" >> "$WORK/api.env"; fi
  set -a; . "$WORK/api.env"; set +a
  node "$ROOT/apps/api/dist/index.js" >> "$WORK/api.log" 2>&1 &
  echo $! > "$WORK/api.pid"
  sleep 2
}

case "${1:-up}" in
  up) up ;;
  egress) egress "$2" ;;
  down) down ;;
  *) echo "usage: $0 up | down" >&2; exit 2 ;;
esac
