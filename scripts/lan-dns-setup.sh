#!/bin/bash
# Writes (and restarts on change) the LAN DNS sync unit. The DNSPod key stays
# in the EnvironmentFile the unit names; this script never reads its values.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
. "$ROOT/scripts/local-env.sh"
need_env ATELIER_DOMAIN ATELIER_LAN_APP_HOST ATELIER_LAN_PREVIEW_HOST ATELIER_DNS_ENV

# systemd does not expand ~, and up.sh honours the override; match both.
DNS_ENV_FILE=${TENCENTCLOUD_DNS_ENV:-$ATELIER_DNS_ENV}
DNS_ENV_FILE=${DNS_ENV_FILE/#\~/$HOME}
unit=$HOME/.config/systemd/user/demo-atelier-lan-dns.service
status=$ROOT/data/run/lan-dns/status.json
mkdir -p "$HOME/.config/systemd/user" "$ROOT/data/run/lan-dns"
chmod 700 "$ROOT/data/run"
cat > "$unit.new" <<UNIT
[Unit]
Description=Atelier LAN DNS sync (demo)
After=network-online.target
Wants=network-online.target
ConditionPathExists=$DNS_ENV_FILE

[Service]
WorkingDirectory=$ROOT
EnvironmentFile=$DNS_ENV_FILE
Environment=DIRECT_DOMAIN=$ATELIER_DOMAIN DIRECT_APP_HOST=$ATELIER_LAN_APP_HOST DIRECT_PREVIEW_HOST=$ATELIER_LAN_PREVIEW_HOST LAN_DNS_STATUS=$status
ExecStart=/usr/bin/node $ROOT/scripts/lan-dns-daemon.mjs
Restart=always
RestartSec=5
UMask=0077

[Install]
WantedBy=default.target
UNIT
if cmp -s "$unit.new" "$unit"; then
  rm "$unit.new"
else
  mv "$unit.new" "$unit"
  systemctl --user daemon-reload
  systemctl --user enable demo-atelier-lan-dns >/dev/null
fi
if [ -s "$DNS_ENV_FILE" ]; then
  systemctl --user restart demo-atelier-lan-dns
else
  # The unit would not start (its condition names the file); stop a live one
  # so it cannot overwrite the unconfigured status five minutes later.
  systemctl --user stop demo-atelier-lan-dns >/dev/null 2>&1 || true
  # Leave the reason the admin page shows instead of a status nobody refreshed.
  printf '{"kind":"unconfigured","reason":"未配置 DNS 密钥"}\n' > "$status.new"
  chmod 644 "$status.new"
  mv "$status.new" "$status"
fi
