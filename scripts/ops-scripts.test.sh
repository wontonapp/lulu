#!/bin/bash
# down.sh must stop every unit and container up.sh creates; status.sh must
# fail loudly when a required piece is down and watch the GPU tunnel and disk.
set -uo pipefail
cd "$(dirname "$0")"
ROOT=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
fail=0

cat >"$tmp/bin/systemctl" <<'STUB'
#!/bin/bash
echo "systemctl $*" >>"$LOG"
exit 0
STUB
cat >"$tmp/bin/docker" <<'STUB'
#!/bin/bash
echo "docker $*" >>"$LOG"
case "$*" in
  *ps*egress*) echo demo-atelier-egress ;;
  *ps*) echo demo-atelier-edge ;;
esac
exit 0
STUB
cat >"$tmp/bin/curl" <<'STUB'
#!/bin/bash
url=${*: -1}
case "$url" in
  *:3022/healthz) exit 7 ;;
  *17860*|*18190*) exit 7 ;;
  *) printf 200 ;;
esac
STUB
chmod +x "$tmp/bin/"*

export LOG="$tmp/log" PATH="$tmp/bin:$PATH"
: >"$LOG"
"$ROOT/down.sh" >/dev/null 2>&1
for want in 'disable --now demo-atelier-h3-tunnel' 'disable --now demo-atelier-frpc' 'disable --now demo-atelier-acme-renew.timer' 'restart=no demo-atelier-egress' 'rm -f demo-atelier-egress' 'rm -f demo-atelier-searxng' 'rm -f demo-atelier-edge'; do
  if grep -q -- "$want" "$LOG"; then echo "ok   down: $want"; else echo "FAIL down misses: $want"; fail=1; fi
done
if grep -q 'demo-atelier-egress.*restart=no\|restart=no demo-atelier-egress' "$LOG"; then echo "ok   down disables egress restart"; else echo "FAIL down leaves egress restarting"; fail=1; fi

: >"$LOG"
out=$("$ROOT/status.sh" 2>&1)
code=$?
if [ "$code" = 1 ]; then echo "ok   status fails when sandboxd is down"; else echo "FAIL status exit $code with sandboxd down"; fail=1; fi
for want in 17860 18190 disk; do
  if printf '%s' "$out" | grep -qi -- "$want"; then echo "ok   status checks $want"; else echo "FAIL status misses $want"; fail=1; fi
done
if printf '%s' "$out" | grep -q 'falls back to host processes'; then echo "FAIL status still claims host fallback"; fail=1; else echo "ok   status does not claim host fallback"; fi

[ "$fail" = 0 ] && echo PASS
exit "$fail"
