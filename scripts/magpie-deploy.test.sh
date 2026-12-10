#!/bin/bash
# Magpie deployment guards that do not need Docker: optional before switch,
# expanded image unit, switch order, fixed health address, egress scheme.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
fail=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }

unit_line=$(grep -n '^unit demo-atelier-api' scripts/up.sh | cut -d: -f1)
state_line=$(grep -n 'api_state_now=' scripts/up.sh | cut -d: -f1)
drain_line=$(grep -n 'drain-api.sh demo-atelier-api' scripts/up.sh | head -1 | cut -d: -f1)
[ -n "$unit_line" ] && [ -n "$state_line" ] && [ -n "$drain_line" ] && [ "$unit_line" -lt "$state_line" ] && [ "$state_line" -lt "$drain_line" ] && grep -q 'api.env.*demo-atelier-api.service' scripts/up.sh && ok 'api restart hashes its written env and unit' || bad 'switch can silently skip the api restart'
grep -q "modelAdminKey !== ''" apps/api/src/app.ts && grep -q "adminKey === ''" apps/api/src/magpie.ts && ok 'empty admin key turns byok off' || bad 'empty key still calls the gateway'
grep -q 'api-running.sha256.*api_state_now\|> data/run/api-running.sha256' scripts/up.sh && ok 'api state is stamped' || bad 'api state is not stamped'
grep -q '^ *MAGPIE_ACTIVE=0$' scripts/up.sh && ok 'magpie starts optional' || bad 'magpie activation is not optional'
grep -q 'ZING_GATEWAY:-' scripts/up.sh && grep -q 'docker network inspect "${MAGPIE_CONTAINER:-zing-magpie}-egress" >/dev/null 2>&1' scripts/up.sh && ok 'switch state and network are both required' || bad 'pre-setup gateway can still count as active'
grep -q 'ZING_IMAGE_BACKENDS:-$image_default' scripts/up.sh && grep -q 'image_default=$ATELIER_IMAGE_BACKENDS' scripts/up.sh && ok 'old image backends kept before switch' || bad 'old image backends are lost'
grep -q 'image-forward.service" <<EOF4' scripts/up.sh && ok 'image unit expands variables' || bad 'image unit is quoted'
grep -q 'is-active --quiet "$unit"' scripts/up.sh && ok 'units are checked active' || bad 'units are not checked active'
disable_line=$(grep -n 'disable --now demo-atelier-magpie-egress.service' scripts/up.sh | cut -d: -f1)
restart_line=$(grep -n 'restart demo-atelier-magpie-egress-user' scripts/up.sh | cut -d: -f1)
[ -n "$disable_line" ] && [ -n "$restart_line" ] && [ "$disable_line" -lt "$restart_line" ] && grep -q 'systemctl --user stop demo-atelier-magpie-egress-user.service' scripts/up.sh && grep -q 'pkill -f "^node \$ROOT/deploy/magpie/(image|gateway)-forward' scripts/up.sh && grep -q 'pkill -f "^\$ROOT/deploy/magpie/bin/smokescreen' scripts/up.sh && grep -q 'is already in use' scripts/up.sh && ok 'units stop before pkill and ports are free' || bad 'units or anchored pkill are missing'
grep -q "upstream.on('close'" deploy/magpie/image-forward.mjs && grep -q "socket.on('close'" deploy/magpie/image-forward.mjs && ok 'image forward closes both sides' || bad 'image forward leaks half-open sockets'
grep -q 'UnsetEnvironment=HTTP_PROXY' scripts/up.sh && ok 'units unset host proxy' || bad 'units inherit host proxy'
grep -q 'pkill -f "^node $ROOT/deploy/magpie/(image|gateway)-forward' scripts/up.sh && ok 'nohup copies are stopped' || bad 'nohup copies survive the systemd switch'
up=$(grep -n '"$here/up.sh"' deploy/magpie/switch.sh | cut -d: -f1)
bind=$(grep -n 'MAGPIE_EGRESS_BIND=$(docker network inspect' deploy/magpie/switch.sh | cut -d: -f1)
[ -n "$up" ] && [ -n "$bind" ] && [ "$up" -lt "$bind" ] && ok 'switch builds the network first' || bad 'switch probes the network before up.sh'
grep -q 'http://$MAGPIE_IP:3425/healthz' deploy/magpie/setup.sh && ok 'health uses the bound address' || bad 'health still uses loopback'
grep -q 'MAGPIE_IP=${prefix%.*}.2' deploy/magpie/up.sh && grep -q -- '--ip "$MAGPIE_IP"' deploy/magpie/up.sh && ok 'container gets a fixed address' || bad 'container address is dynamic'
grep -qF '*"$here/bin/smokescreen"*' deploy/magpie/up.sh && ok 'only our proxy binary is allowed' || bad 'foreign smokescreen is allowed'
grep -q 'NetworkSettings.Networks.*IPAddress.*MAGPIE_IP' deploy/magpie/up.sh && grep -q 'MAGPIE_ADDR=$MAGPIE_IP:3425' deploy/magpie/up.sh && ok 'ip and addr are compared' || bad 'recreate condition misses config'
! grep -q 'Corefile' deploy/magpie/up.sh && ok 'no dead dns sidecar' || bad 'dns sidecar is still wired'
count=$(grep -c 'restart demo-atelier-preview' scripts/up.sh)
[ "$count" = 1 ] && ok 'preview restarts once' || bad "preview restarts $count times"
grep -q 'GATEWAY_IP=${gateway_prefix%.*}.2' scripts/up.sh && ok 'gateway unit gets a plain IP' || bad 'gateway unit IP is malformed'
grep -q 'MAGPIE_PORT:-3437' scripts/up.sh && ok 'gateway port has a set -u default' || bad 'gateway port crashes under set -u'
grep -q 'EGRESS_BIND:18190' scripts/up.sh && grep -q '127.0.0.1:$GATEWAY_PORT' scripts/up.sh && grep -q 'is not listening' scripts/up.sh && ok 'units wait and fail for all ports' || bad 'units are only checked active'
! grep -q 'process.exit' deploy/magpie/gateway-forward.mjs && ok 'one socket error keeps the forwarder' || bad 'one socket error exits the forwarder'
grep -q "upstream.on('close'" deploy/magpie/gateway-forward.mjs && grep -q "socket.on('close'" deploy/magpie/gateway-forward.mjs && ok 'forward closes both sides' || bad 'forward leaks half-open sockets'
grep -q 'MAGPIE_GATEWAY_IP' deploy/magpie/gateway-forward.mjs && ok 'forwarder takes the fixed address' || bad 'forwarder still inspects a stale address'
out=$(MAGPIE_UPSTREAM_URL=http://192.0.2.10/v1 sh deploy/magpie/egress-args.sh platform)
[ "$(printf '%s\n' "$out" | grep -A1 -- --allow-address | sed -n '2p')" = '192.0.2.10:80' ] && ok 'http upstream defaults to 80' || bad 'http upstream port is wrong'

[ "$fail" = 0 ] && echo PASS
exit "$fail"
