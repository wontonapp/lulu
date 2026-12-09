#!/bin/bash
# Stop the demo stack. Data, secrets and accounts stay.
set -uo pipefail
cd "$(dirname "$0")/.."

for unit in demo-atelier-api demo-atelier-preview demo-atelier-sandboxd demo-atelier-lan-dns \
  demo-atelier-h3-tunnel.service demo-atelier-frpc.service demo-atelier-acme-renew.timer; do
  systemctl --user disable --now "$unit" >/dev/null 2>&1 || true
done
for name in demo-atelier-edge demo-atelier-searxng demo-atelier-gotenberg demo-atelier-egress; do
  docker update --restart=no "$name" >/dev/null 2>&1 || true
  docker rm -f "$name" >/dev/null 2>&1 || true
done
docker network rm demo-atelier-sandbox-internal demo-atelier-connector-internal demo-atelier-office-internal demo-atelier-net >/dev/null 2>&1 || true
echo "stopped (data/, secrets/, accounts kept)"
