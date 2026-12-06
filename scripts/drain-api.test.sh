#!/bin/bash
# Behavior of scripts/drain-api.sh against a fake systemd that reintroduces the
# Restart=always race: SIGTERM makes the process exit, the unit goes
# "activating" and comes back "active" two seconds later.
set -uo pipefail
cd "$(dirname "$0")"
ROOT=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
fail=0

cat >"$tmp/bin/systemctl" <<'STUB'
#!/bin/bash
cmd=$2
case "$cmd" in
  is-active)
    [ "$(cat "$STATE")" = active ]
    ;;
  kill)
    echo "kill $3" >>"$LOG"
    echo activating >"$STATE"
    ( sleep 2; [ "$(cat "$STATE")" = activating ] && echo active >"$STATE" ) &
    ;;
  stop)
    echo stop >>"$LOG"
    echo stopping >"$STATE"
    sleep 1
    echo inactive >"$STATE"
    ;;
  *)
    exit 0
    ;;
esac
STUB
cat >"$tmp/bin/curl" <<'STUB'
#!/bin/bash
printf '{"running":2}'
STUB
chmod +x "$tmp/bin/"*

run() {
  export STATE="$tmp/state" LOG="$tmp/log" PATH="$tmp/bin:$PATH"
  : >"$LOG"
  DRAIN_GRACE_SECONDS=2 "$ROOT/drain-api.sh" demo-atelier-api
}

echo active >"$tmp/state"
start=$(date +%s)
run
elapsed=$(( $(date +%s) - start ))
if [ "$(cat "$tmp/state")" = inactive ] && [ "$elapsed" -ge 1 ]; then echo "ok   stopped and waited (${elapsed}s)"; else echo "FAIL stop did not wait or unit left $(cat "$tmp/state")"; fail=1; fi
if grep -qx 'stop' "$tmp/log"; then echo "ok   used systemctl stop"; else echo "FAIL did not use systemctl stop"; fail=1; fi
if grep -q '^kill' "$tmp/log"; then echo "FAIL used systemctl kill: $(grep '^kill' "$tmp/log" | tr '\n' ' ')"; fail=1; else echo "ok   no systemctl kill"; fi

: >"$tmp/log"
echo inactive >"$tmp/state"
run
if [ -s "$tmp/log" ]; then echo "FAIL touched an already stopped unit: $(tr '\n' ' ' <"$tmp/log")"; fail=1; else echo "ok   inactive unit is left alone"; fi

[ "$fail" = 0 ] && echo PASS
exit "$fail"
