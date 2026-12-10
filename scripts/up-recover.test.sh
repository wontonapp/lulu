#!/bin/bash
# A failed deploy after the API has been drained must start the API again and
# still exit non-zero. Drives the real up.sh against stub systemd/docker/curl.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
export ATELIER_LOCAL_ENV=$ROOT/deploy/local.env.example
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
NODE_BIN=${NODE_BIN:-$(command -v node)}
export NODE_BIN
mkdir -p "$tmp/bin" "$tmp/home/.config/systemd/user" "$ROOT/data/run" "$ROOT/apps/web/dist" "$ROOT/secrets"
mkdir -p "$tmp/home/atelier/defaults"/{ui,characters,potions}
for f in mint-entry-character.mp4 mint-entry-character-poster.png mint-entry-transform.mp4 mint-entry-transform-poster.png; do : >"$tmp/home/atelier/defaults/ui/$f"; done
printf '<html></html>' >"$ROOT/apps/web/dist/index.html"
fail=0

cat >"$tmp/bin/systemctl" <<'STUB'
#!/bin/bash
unit=${*: -1}
echo "systemctl $*" >>"$LOG"
case "$2" in
  is-active) if [ "$(cat "$STATE/$unit" 2>/dev/null)" = active ]; then exit 0; else exit 1; fi ;;
  stop) echo inactive >"$STATE/$unit" ;;
  start|restart) echo active >"$STATE/$unit" ;;
  status) echo "status $unit" ;;
esac
exit 0
STUB
cat >"$tmp/bin/docker" <<'STUB'
#!/bin/bash
echo "docker $*" >>"$LOG"
exit 0
STUB
cat >"$tmp/bin/curl" <<'STUB'
#!/bin/bash
url=${*: -1}
case "$url" in
  *:3022/healthz*) [ "${SBD_OK:-0}" = 1 ] && printf '{"status":"ok"}' && exit 0; exit 7 ;;
  *:3020/healthz*|*:3026/healthz*) [ "$(cat "$STATE/demo-atelier-api" 2>/dev/null)" = active ] && printf 200 && exit 0; exit 7 ;;
  *:3024*|*:3023*|*10.203.0.2:3000*|*17860*|*18190*) printf 200 ;;
esac
STUB
cat >"$tmp/bin/sleep" <<'STUB'
#!/bin/bash
exit 0
STUB
cat >"$tmp/bin/corepack" <<'STUB'
#!/bin/bash
exit 0
STUB
cat >"$tmp/bin/node" <<'STUB'
#!/bin/bash
case "$*" in
  *scripts/sync-accounts.mjs*|*scripts/seed.mjs*) exit 0 ;;
esac
exec "$NODE_BIN" "$@"
STUB
chmod +x "$tmp/bin/"*

run() {
  rm -rf "$tmp/state" && mkdir -p "$tmp/state"
  echo active >"$tmp/state/demo-atelier-api"
  echo active >"$tmp/state/demo-atelier-sandboxd"
  : >"$LOG"
  # A previous run leaves matching stamps behind; the healthy case needs the
  # first (or any) deploy to still see a restart as necessary.
  rm -f "$ROOT/data/run/build-api.sha256" "$ROOT/data/run/api-running.sha256"
  PATH="$tmp/bin:$PATH" HOME="$tmp/home" LOG="$LOG" STATE="$tmp/state" \
    TMPDIR="$tmp" PUBLIC_ENABLED=0 SBD_OK="$1" "$ROOT/scripts/up.sh" >"$tmp/out" 2>&1
  code=$?
}

LOG=$tmp/log
run 0
if [ "$code" != 0 ]; then echo "ok   failed deploy exits non-zero ($code)"; else echo "FAIL failed deploy exited 0"; fail=1; fi
if grep -q "部署失败，API 已重新拉起" "$tmp/out"; then echo "ok   says the API was restarted"; else echo "FAIL no restart message"; fail=1; fi
stop_line=$(grep -n 'systemctl --user stop demo-atelier-api' "$LOG" | cut -d: -f1)
start_line=$(grep -n 'systemctl --user start demo-atelier-api' "$LOG" | tail -1 | cut -d: -f1)
if [ -n "$start_line" ] && [ -n "$stop_line" ] && [ "$start_line" -gt "$stop_line" ]; then
  echo "ok   API started after the drain"
else
  echo "FAIL API was not restarted after the drain (stop=$stop_line start=$start_line)"; fail=1
fi
if [ "$(cat "$tmp/state/demo-atelier-api")" = active ]; then echo "ok   API is left running"; else echo "FAIL API left stopped"; fail=1; fi

run 1
if [ "$code" = 0 ]; then echo "ok   healthy deploy exits 0"; else echo "FAIL healthy deploy exited $code: $(tail -3 "$tmp/out")"; fail=1; fi
if grep -q "部署失败" "$tmp/out"; then echo "FAIL healthy deploy reported a failure"; fail=1; else echo "ok   healthy deploy has no failure message"; fi
starts=$(grep -c 'systemctl --user start demo-atelier-api' "$LOG")
if [ "$starts" = 1 ]; then echo "ok   healthy deploy starts the API once"; else echo "FAIL healthy deploy started API $starts times"; fail=1; fi

[ "$fail" = 0 ] && echo PASS
exit "$fail"
