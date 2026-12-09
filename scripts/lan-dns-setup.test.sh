#!/bin/bash
# The unit must name an absolute credential path (systemd does not expand ~)
# and honour TENCENTCLOUD_DNS_ENV exactly like up.sh does.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/home/secrets" "$tmp/bin"
printf 'touched\n' >"$tmp/home/secrets/dns.env"
cat > "$tmp/bin/systemctl" <<'STUB'
#!/bin/bash
echo "systemctl $*" >> "$LOG"
exit 0
STUB
chmod +x "$tmp/bin/systemctl"
cat > "$tmp/local.env" <<ENV
ATELIER_DOMAIN=atelier.example
ATELIER_LAN_APP_HOST=lan.zel.atelier.example
ATELIER_LAN_PREVIEW_HOST=lan.page.zel.atelier.example
ATELIER_DNS_ENV=~/secrets/dns.env
ENV
unit="$tmp/home/.config/systemd/user/demo-atelier-lan-dns.service"
fail=0

: >"$tmp/log"
HOME="$tmp/home" PATH="$tmp/bin:$PATH" LOG="$tmp/log" ATELIER_LOCAL_ENV="$tmp/local.env" \
  "$ROOT/scripts/lan-dns-setup.sh" >/dev/null 2>&1
code=$?
[ "$code" = 0 ] || { echo "FAIL setup exited $code"; fail=1; }
if grep -q "systemctl --user restart demo-atelier-lan-dns" "$tmp/log" && ! grep -q "systemctl --user stop demo-atelier-lan-dns" "$tmp/log"; then
  echo "ok   credentials restart without stopping"
else
  echo "FAIL credentialed run restarted/stopped wrong: $(tr '\n' ';' <"$tmp/log")"; fail=1
fi
if grep -qx "ConditionPathExists=$tmp/home/secrets/dns.env" "$unit" 2>/dev/null; then
  echo "ok   ~ expanded to an absolute path"
else
  echo "FAIL unit kept a literal ~: $(grep ConditionPathExists "$unit" 2>/dev/null)"; fail=1
fi

printf 'touched\n' >"$tmp/other.env"
HOME="$tmp/home" PATH="$tmp/bin:$PATH" LOG="$tmp/log" ATELIER_LOCAL_ENV="$tmp/local.env" \
  TENCENTCLOUD_DNS_ENV="$tmp/other.env" "$ROOT/scripts/lan-dns-setup.sh" >/dev/null 2>&1
if grep -qx "EnvironmentFile=$tmp/other.env" "$unit" 2>/dev/null; then
  echo "ok   TENCENTCLOUD_DNS_ENV wins"
else
  echo "FAIL override ignored: $(grep EnvironmentFile "$unit" 2>/dev/null)"; fail=1
fi


printf 'ATELIER_DOMAIN=atelier.example\nATELIER_LAN_APP_HOST=lan.zel.atelier.example\nATELIER_LAN_PREVIEW_HOST=lan.page.zel.atelier.example\nATELIER_DNS_ENV=%s/missing.env\n' "$tmp" >"$tmp/no-creds.env"
: >"$tmp/log"
HOME="$tmp/home" PATH="$tmp/bin:$PATH" LOG="$tmp/log" ATELIER_LOCAL_ENV="$tmp/no-creds.env" \
  "$ROOT/scripts/lan-dns-setup.sh" >/dev/null 2>&1
if grep -q "systemctl --user stop demo-atelier-lan-dns" "$tmp/log" && ! grep -q "systemctl --user restart demo-atelier-lan-dns" "$tmp/log" \
  && grep -q '"kind":"unconfigured"' "$ROOT/data/run/lan-dns/status.json"; then
  echo "ok   missing credentials stop without restart and write unconfigured"
else
  echo "FAIL old daemon keeps running after the credentials disappear (log: $(tr '\n' ';' <"$tmp/log"))"; fail=1
fi

[ "$fail" = 0 ] && echo PASS
exit "$fail"
