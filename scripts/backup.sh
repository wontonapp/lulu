#!/bin/bash
# One verified backup of the database, secrets and small runtime files.
# Media stays where it is; its paths and sizes go into the manifest instead.
set -euo pipefail
umask 077
ROOT=$(cd "$(dirname "$0")/.." && pwd)
. "$ROOT/scripts/local-env.sh"
DATA=${ATELIER_DATA_DIR:-$ROOT/data}
SECRETS=${ATELIER_SECRETS_DIR:-$ROOT/secrets}
OUT=${BACKUP_DIR:-$(expand_home "$ATELIER_BACKUP_DIR")}
KEEP=${BACKUP_KEEP:-7}
SQLITE=${BACKUP_SQLITE:-sqlite3}
MEDIA=(artifacts storage mint defaults)

[ -f "$DATA/atelier.db" ] || { echo "没有数据库 $DATA/atelier.db" >&2; exit 1; }
mkdir -p "$OUT"
ts=$(date +%Y%m%d-%H%M%S)
work=$OUT/.partial-$ts
rm -rf "$work"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/data" "$work/secrets"

# SQLite's backup API copies a consistent database, WAL included.
"$SQLITE" -readonly "file:$DATA/atelier.db?mode=ro" ".backup '$work/atelier.db'"
if [ "$("$SQLITE" "$work/atelier.db" 'PRAGMA integrity_check;')" != ok ]; then
  echo "备份完整性检查失败" >&2
  exit 1
fi

for dir in "${MEDIA[@]}"; do
  [ -d "$DATA/$dir" ] || continue
  (cd "$DATA" && find "$dir" -type f -printf '%s\t%p\n') || true
done | sort -k2 >"$work/media-manifest.txt"
awk -F'\t' '{ bytes += $1; files += 1 } END { printf "%d files\t%d bytes\n", files, bytes }' "$work/media-manifest.txt" >"$work/media-total-bytes.txt"

excludes=()
for dir in "${MEDIA[@]}"; do excludes+=(--exclude="$dir"); done
excludes+=(--exclude='*.db*' --exclude='defaults.bak-*' --exclude=loadtest --exclude=office-cache)
tar -C "$DATA" "${excludes[@]}" -cf - . | tar -C "$work/data" -xf -
[ -d "$SECRETS" ] && { tar -C "$SECRETS" -cf - . | tar -C "$work/secrets" -xf -; }

mv "$work" "$OUT/$ts"
trap - EXIT

find "$OUT" -maxdepth 1 -type d -name '[0-9]*-[0-9]*' | sort -r | tail -n "+$((KEEP + 1))" | while read -r old; do
  rm -rf "$old"
done

echo "备份完成：$OUT/$ts（$(du -sh "$OUT/$ts" | cut -f1)，媒体 $(cut -f1 "$OUT/$ts/media-total-bytes.txt") 已记清单）"
