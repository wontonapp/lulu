#!/bin/bash
# Backups must be consistent, verified, pruned to seven, and leave the big
# media out while still recording what and how much it was.
set -uo pipefail
cd "$(dirname "$0")"
ROOT=$PWD
export ATELIER_LOCAL_ENV=$(cd ../deploy && pwd)/local.env.example
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
data=$tmp/data
out=$tmp/backups
secrets=$tmp/secrets
mkdir -p "$data/artifacts/pages/p1/v1" "$data/storage/staging/u/t" "$data/run" "$secrets"
printf 'secret\n' >"$secrets/session.key"
printf 'runtime\n' >"$data/run/api.env"
printf '%0.sx' $(seq 1 20000) >"$data/artifacts/pages/p1/v1/index.html"
sqlite3 "$data/atelier.db" "CREATE TABLE marks (id TEXT PRIMARY KEY); INSERT INTO marks VALUES ('before');"
run() { ATELIER_DATA_DIR=$data ATELIER_SECRETS_DIR=$secrets BACKUP_DIR=$out "$ROOT/backup.sh"; }

if run >"$tmp/out"; then echo "ok   backup exits 0"; else echo "FAIL backup failed: $(cat "$tmp/out")"; fail=1; fi
latest=$(find "$out" -maxdepth 1 -type d -name '[0-9]*' | sort | tail -1)
[ -n "$latest" ] || { echo "FAIL no backup directory"; exit 1; }
if [ "$(sqlite3 "$latest/atelier.db" 'PRAGMA integrity_check;')" = ok ] && [ "$(sqlite3 "$latest/atelier.db" 'SELECT count(*) FROM marks;')" = 1 ]; then
  echo "ok   database backed up and intact"
else
  echo "FAIL database backup bad"; fail=1
fi
if [ "$(cat "$latest/secrets/session.key")" = secret ]; then echo "ok   secrets copied"; else echo "FAIL secrets missing"; fail=1; fi
if [ -f "$latest/data/run/api.env" ]; then echo "ok   small data files copied"; else echo "FAIL small data file missing"; fail=1; fi
if [ ! -e "$latest/data/artifacts/pages/p1/v1/index.html" ]; then echo "ok   media itself not copied"; else echo "FAIL media was copied"; fail=1; fi
if grep -q 'pages/p1/v1/index.html' "$latest/media-manifest.txt" && grep -q '20000 bytes' "$latest/media-total-bytes.txt"; then
  echo "ok   media manifest and total recorded"
else
  echo "FAIL media manifest/total missing"; fail=1
fi
if [ "$(find "$out" -maxdepth 1 -type d -name '[0-9]*' | wc -l)" = 1 ]; then echo "ok   private temp dirs do not count"; else echo "FAIL stray backup dirs"; fail=1; fi

for i in 1 2 3 4 5 6 7; do mkdir -p "$out/2020010$i-000000"; done
run >/dev/null
if [ "$(find "$out" -maxdepth 1 -type d -name '[0-9]*' | wc -l)" = 7 ]; then echo "ok   keeps the newest seven"; else echo "FAIL pruning left $(find "$out" -maxdepth 1 -type d -name '[0-9]*' | wc -l)"; fail=1; fi
if [ ! -e "$out/20200101-000000" ]; then echo "ok   oldest pruned"; else echo "FAIL oldest kept"; fail=1; fi

cat >"$tmp/sqlite3" <<'STUB'
#!/bin/bash
out=${*: -1}
mkdir -p "$(dirname "$out")"
/usr/bin/sqlite3 "$@" || exit 1
case "$out" in *integrity_check*) echo broken ;; esac
STUB
chmod +x "$tmp/sqlite3"
if PATH="$tmp:$PATH" BACKUP_SQLITE="$tmp/sqlite3" run >"$tmp/out" 2>&1; then
  echo "FAIL integrity failure passed"
  fail=1
else
  echo "ok   integrity failure exits nonzero"
fi
if [ "$(find "$out" -maxdepth 1 -type d -name '[0-9]*' | wc -l)" = 7 ]; then echo "ok   failed run leaves no partial backup"; else echo "FAIL partial backup left behind"; fail=1; fi

[ "$fail" = 0 ] && echo PASS
exit "$fail"
