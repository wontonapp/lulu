#!/bin/bash
# The probe writes one alert file while something is wrong and removes it once
# everything is healthy again.
set -uo pipefail
cd "$(dirname "$0")"
ROOT=$PWD
export ATELIER_LOCAL_ENV=$(cd ../deploy && pwd)/local.env.example
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
fail=0
alert=$tmp/alerts/demo-atelier.txt

echo 0 >"$tmp/health-fail"
echo $((200 * 1024 * 1024)) >"$tmp/disk"
cat >"$tmp/bin/curl" <<'STUB'
#!/bin/bash
[ "$(cat "$HEALTH_FAIL")" = 1 ] && exit 7
exit 0
STUB
cat >"$tmp/bin/df" <<'STUB'
#!/bin/bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/x 100 0 %s 0%% /\n' "$(cat "$DISK")"
STUB
chmod +x "$tmp/bin/"*
export HEALTH_FAIL="$tmp/health-fail" DISK="$tmp/disk" ALERT_FILE="$alert" PATH="$tmp/bin:$PATH"

probe() { "$ROOT/alert-check.sh"; }

probe
if [ ! -e "$alert" ]; then echo "ok   healthy leaves no alert"; else echo "FAIL alert on healthy host: $(cat "$alert")"; fail=1; fi
echo 1 >"$tmp/health-fail"
probe
if grep -q 'healthz' "$alert" 2>/dev/null; then echo "ok   health failure alerts"; else echo "FAIL health failure missed"; fail=1; fi
echo 0 >"$tmp/health-fail"
echo $((50 * 1024 * 1024)) >"$tmp/disk"
probe
if grep -q '磁盘' "$alert" 2>/dev/null; then echo "ok   low disk alerts"; else echo "FAIL low disk missed"; fail=1; fi
if grep -q 'healthz' "$alert" 2>/dev/null; then echo "FAIL recovered health still in alert"; fail=1; else echo "ok   stale reason removed"; fi
DISK_MIN_FREE_GB=10 probe
if [ ! -e "$alert" ]; then echo "ok   threshold is overridable"; else echo "FAIL DISK_MIN_FREE_GB ignored: $(cat "$alert")"; fail=1; fi
echo $((200 * 1024 * 1024)) >"$tmp/disk"
probe
if [ ! -e "$alert" ]; then echo "ok   alert cleared after recovery"; else echo "FAIL alert stayed: $(cat "$alert")"; fail=1; fi

[ "$fail" = 0 ] && echo PASS
exit "$fail"
