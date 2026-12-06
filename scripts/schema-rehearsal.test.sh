#!/bin/bash
# schema_rehearsal must fail on export, import or open errors, even though it
# runs under `if !` (which disables set -e for the whole function).
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/work/data" "$tmp/work/apps/api" "$tmp/state"
printf 'x' >"$tmp/work/data/atelier.db"
fail=0
ok() { echo "ok   $*"; }
no() { echo "FAIL $*"; fail=1; }

cat >"$tmp/bin/sqlite3" <<'STUB'
#!/bin/bash
n=$(( $(cat "$STATE/calls" 2>/dev/null || echo 0) + 1 ))
echo "$n" >"$STATE/calls"
case "$FAIL_AT:$n" in
  *:0) ;;
  export:1) exit 3 ;;
  import:2) exit 4 ;;
esac
if [ "$n" = 1 ]; then printf 'CREATE TABLE t (id TEXT);\n'; else cat >/dev/null; fi
STUB
cat >"$tmp/bin/node" <<'STUB'
#!/bin/bash
[ "${FAIL_AT:-}" = open ] && exit 5
exit 0
STUB
chmod +x "$tmp/bin/"*

run() {
  : >"$tmp/state/calls"
  ( cd "$tmp/work" && PATH="$tmp/bin:$PATH" STATE="$tmp/state" FAIL_AT="$1" bash -c "source <(sed -n '/^schema_rehearsal()/,/^}/p' '$ROOT/scripts/up.sh'); schema_rehearsal" >/dev/null 2>&1 )
}

run '' && ok "all steps pass" || no "happy path failed"
if run export; then no "export failure swallowed"; else ok "export failure detected"; fi
if run import; then no "import failure swallowed"; else ok "import failure detected"; fi
if run open; then no "open failure swallowed"; else ok "open failure detected"; fi

[ "$fail" = 0 ] && echo PASS
exit "$fail"
