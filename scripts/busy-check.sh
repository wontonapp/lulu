#!/bin/bash
# Refuse a deploy while user work is still running. Prints what blocks it.
set -euo pipefail
cd "$(dirname "$0")/.."
DB=${ATELIER_DB:-data/atelier.db}
[ -f "$DB" ] || exit 0
tasks=$(sqlite3 -readonly "$DB" "select count(*) from tasks where status in ('running','queued') and deleted_at is null")
gen=$(sqlite3 -readonly "$DB" "select count(*) from gen_jobs where state in ('queued','dispatched','running')")
mint=$(sqlite3 -readonly "$DB" "select count(*) from mint_attempts where state in ('running','assembling')")
busy=0
[ "$tasks" = 0 ] || { echo "还有 $tasks 个任务在跑或排队"; busy=1; }
[ "$gen" = 0 ] || { echo "还有 $gen 个铸造作业在排队或生成"; busy=1; }
[ "$mint" = 0 ] || { echo "还有 $mint 个铸造尝试在生成或合成"; busy=1; }
exit "$busy"
