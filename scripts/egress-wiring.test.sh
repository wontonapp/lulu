#!/bin/bash
# The instance API and its sandboxes must reach the instance's own squid even
# after the egress container got a new address: both point at its Docker name.
# The API also needs the directory squid mounts, or every connector is refused.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
ROOT=$PWD
tmp=$(mktemp -d)
trap 'kill "${relay:-}" 2>/dev/null; rm -rf "$tmp"' EXIT
fail=0
mkdir -p "$tmp/bin"

cat >"$tmp/bin/docker" <<'STUB'
#!/bin/bash
echo "docker $*" >>"$LOG"
case "$*" in
  "run "*) exit 0 ;;
  "network connect"*) exit 0 ;;
esac
exit 0
STUB
chmod +x "$tmp/bin/docker"
export LOG="$tmp/docker.log" PATH="$tmp/bin:$PATH"

# start_egress waits for its proxy port on the address it is given.
node -e 'require("net").createServer((s) => s.end()).listen(3128, "127.0.0.1")' &
relay=$!
sleep 0.3

export ATELIER_LOCAL_ENV="$ROOT/deploy/local.env.example"
export ATELIER_DOMAIN=atelier.test ATELIER_MODEL_BASE_URL=http://127.0.0.1:1 ATELIER_MODEL=x
export ATELIER_GEN_BACKENDS='[]' ATELIER_IMAGE_BACKENDS='[]' ATELIER_DEFAULTS_DIR=/tmp ATELIER_POTIONS_DIR=/tmp
export ATELIER_PROD_TLS_DIR=/tmp ATELIER_SSH_CONFIG=/tmp/none ATELIER_RUN_ROOT="$tmp/run"
# shellcheck disable=SC1091
. "$ROOT/scripts/instance.sh"

start_egress "$tmp" proof sandbox-out connector-out out-net 10.99.0.0/24 127.0.0.1 127.0.0.1 || fail=1

if [ -f "$tmp/acl/000-empty.conf" ]; then echo "ok   instance creates the mounted ACL dir"; else echo "FAIL no ACL dir"; fail=1; fi
if grep -q -- "-v $tmp/acl:/etc/squid/connector-acl:ro" "$LOG"; then echo "ok   squid mounts the instance ACL dir"; else echo "FAIL squid does not mount the ACL dir"; fail=1; fi
for want in \
  'SANDBOX_HTTP_PROXY=http://127.0.0.1:3128' \
  'SANDBOX_CONNECTOR_PROXY=http://127.0.0.1:3129' \
  "CONNECTORS_ACL_DIR=$tmp/acl"; do
  if grep -qxF -- "$want" "$tmp/egress.env" 2>/dev/null; then echo "ok   api gets $want"; else echo "FAIL api env misses: $want"; fail=1; fi
done

# Production writes and mounts the same directory, and the API may write it.
for want in \
  "CONNECTORS_ACL_DIR=\$ROOT/data/egress/connector-acl" \
  "EGRESS_ACL_DIR=\$ROOT/data/egress/connector-acl" \
  "-v \"\$ROOT/data/egress/connector-acl:/etc/squid/connector-acl:ro\""; do
  if grep -qF -- "$want" scripts/up.sh; then echo "ok   production: $want"; else echo "FAIL production misses: $want"; fail=1; fi
done
api_block=$(awk '/echo "NODE_ENV=production"/{on=1} on{print} /data\/run\/api\.env\.new/{on=0}' scripts/up.sh)
if grep -qF 'SANDBOX_CONNECTOR_PROXY=http://10.202.0.2:3129' <<<"$api_block"; then
  echo 'ok   production api.env gets the connector proxy'
else
  echo 'FAIL production api.env misses SANDBOX_CONNECTOR_PROXY'; fail=1
fi
if grep -q 'EGRESS_CONTAINER=demo-atelier-$(cat "$dir/name")-egress' scripts/instance.sh; then
  echo "ok   sandboxd reloads this instance's squid"
else
  echo 'FAIL sandboxd reloads the production squid'; fail=1
fi
if grep -qF 'include /etc/squid/connector-acl/*.conf' deploy/egress/squid.conf; then
  echo "ok   production squid reads the ACL dir"
else
  echo "FAIL production squid does not include the ACL dir"; fail=1
fi

if grep -qF "NO_PROXY=127.0.0.1,localhost,::1,10.203.0.2" scripts/up.sh; then
  echo "ok   production NO_PROXY covers the office bridge"
else
  echo 'FAIL production NO_PROXY misses 10.203.0.2'; fail=1
fi
if grep -qF "NO_PROXY=127.0.0.1,localhost,::1,\$office_ip" scripts/instance.sh; then
  echo "ok   instance NO_PROXY covers its office bridge"
else
  echo 'FAIL instance NO_PROXY misses the office IP'; fail=1
fi
if grep -qF "curl -sf --noproxy '*' -m 2 http://10.203.0.2:3000/health" scripts/up.sh; then
  echo "ok   office health probe bypasses proxies"
else
  echo 'FAIL office health probe would go through a proxy'; fail=1
fi
if grep -qF 'DNS_ENV_FILE=$(expand_home "${TENCENTCLOUD_DNS_ENV:-$ATELIER_DNS_ENV}")' scripts/up.sh; then
  echo "ok   DNS credential path is expanded and overridable"
else
  echo 'FAIL DNS credential path is not expanded like the setup script'; fail=1
fi

[ "$fail" = 0 ] && echo PASS
exit "$fail"
