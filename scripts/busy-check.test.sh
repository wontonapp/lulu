#!/bin/bash
# A deploy may only proceed when no task, generation job or mint attempt is
# mid-flight; the check must name what is still running.
set -uo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
db=$tmp/test.db
sqlite3 "$db" "
  CREATE TABLE tasks (id TEXT PRIMARY KEY, status TEXT, deleted_at INTEGER);
  CREATE TABLE gen_jobs (id TEXT PRIMARY KEY, state TEXT);
  CREATE TABLE mint_attempts (id TEXT PRIMARY KEY, state TEXT);
"

probe() {
  out=$(ATELIER_DB="$db" ./busy-check.sh 2>&1)
  code=$?
}

expect_free() {
  probe
  if [ "$code" = 0 ]; then echo "ok   $1"; else echo "FAIL $1: $out"; fail=1; fi
}
expect_busy() {
  probe
  if [ "$code" = 1 ] && printf '%s' "$out" | grep -q "$2"; then echo "ok   $1"; else echo "FAIL $1 (exit $code): $out"; fail=1; fi
}

expect_free "empty db"
sqlite3 "$db" "INSERT INTO tasks VALUES ('t1','running',NULL)"
expect_busy "running task" "1 个任务"
sqlite3 "$db" "UPDATE tasks SET deleted_at = 1"
expect_free "deleted task"
sqlite3 "$db" "INSERT INTO gen_jobs VALUES ('g1','dispatched')"
expect_busy "dispatched gen job" "1 个铸造作业"
sqlite3 "$db" "UPDATE gen_jobs SET state = 'done'"
sqlite3 "$db" "INSERT INTO mint_attempts VALUES ('m1','assembling')"
expect_busy "assembling mint attempt" "1 个铸造尝试"

[ "$fail" = 0 ] && echo PASS
exit "$fail"
