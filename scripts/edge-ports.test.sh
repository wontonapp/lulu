#!/bin/bash
# scripts/edge-ports.sh must stop a deploy on a real foreign listener, name its
# pid and command line, ignore the old edge's pids, and only treat a wildcard
# bind as a clash for a 127.0.0.1 target.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SCRIPT=$ROOT/scripts/edge-ports.sh
tmp=$(mktemp -d)
pids=()
fail=0
export EDGE_IMAGE=${EDGE_IMAGE:-nginx:1.30.2-alpine}

cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null; done
  rm -rf "$tmp"
}
trap cleanup EXIT

free_port() {
  node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}
hold() { # <host> <port>
  node -e 'require("net").createServer().listen(+process.argv[2],process.argv[1]);setTimeout(()=>{},60000)' "$1" "$2" &
  pids+=($!)
  for _ in $(seq 1 100); do
    node -e 'const s=require("net").connect(+process.argv[2],process.argv[1],()=>{s.end();process.exit(0)}).on("error",()=>process.exit(1))' "$1" "$2" && return 0
    sleep 0.05
  done
  echo "holder on $1:$2 did not listen" >&2
  return 1
}
write_conf() { printf 'server {\n  listen %s default_server;\n}\n' "$1" >"$tmp/edge.conf"; }
run() {
  out=$(bash "$SCRIPT" "$tmp" "$@" 2>&1)
  rc=$?
}

echo "== a foreign listener fails with pid and command line"
port=$(free_port)
write_conf "127.0.0.1:$port"
hold 127.0.0.1 "$port" || fail=1
pid=${pids[-1]}
run
if [ "$rc" = 1 ] && grep -q "pid $pid" <<<"$out" && grep -q "node" <<<"$out"; then
  echo "ok   conflict names pid and cmdline"
else
  echo "FAIL conflict rc=$rc out=$out"; fail=1
fi
kill "$pid" 2>/dev/null; sleep 0.2

echo "== the old edge's own pid is allowed"
port=$(free_port)
write_conf "127.0.0.1:$port"
hold 127.0.0.1 "$port" || fail=1
pid=${pids[-1]}
run "$pid"
if [ "$rc" = 0 ]; then echo "ok   allowed pid"; else echo "FAIL allowed pid rc=$rc out=$out"; fail=1; fi
run
kill "$pid" 2>/dev/null; sleep 0.2

echo "== a wildcard target clashes with a loopback listener"
port=$(free_port)
write_conf "$port"
hold 127.0.0.1 "$port" || fail=1
pid=${pids[-1]}
run
if [ "$rc" = 1 ]; then echo "ok   wildcard clash"; else echo "FAIL wildcard rc=$rc out=$out"; fail=1; fi
kill "$pid" 2>/dev/null; sleep 0.2

echo "== another concrete address does not clash with 127.0.0.1"
port=$(free_port)
write_conf "127.0.0.1:$port"
hold 127.0.0.2 "$port" || fail=1
pid=${pids[-1]}
run
if [ "$rc" = 0 ]; then echo "ok   other address"; else echo "FAIL other address rc=$rc out=$out"; fail=1; fi
kill "$pid" 2>/dev/null; sleep 0.2

echo "== an empty port is free"
port=$(free_port)
write_conf "127.0.0.1:$port"
run
if [ "$rc" = 0 ]; then echo "ok   free port"; else echo "FAIL free port rc=$rc out=$out"; fail=1; fi

[ "$fail" = 0 ] && echo PASS
exit "$fail"
