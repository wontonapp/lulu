#!/bin/bash
# Removes the audio track from voiced clips, in place and without re-encoding
# the picture. Idempotent: silent files are left untouched, so a second run
# does nothing.
#
# Data directory (also brings gen_files.bytes / sha256 in line with the file):
#   scripts/strip-audio.sh --db <库文件> <数据目录>
#
# Plain directory (no DB; every file to change is first copied to
# <目录>.bak-a69b/<相对路径>, an existing backup is never overwritten):
#   scripts/strip-audio.sh <目录>
set -euo pipefail

usage() {
  echo "用法：scripts/strip-audio.sh --db <库文件> <数据目录>" >&2
  echo "      scripts/strip-audio.sh <目录>" >&2
  exit 2
}

if [ "${1:-}" = '--db' ]; then
  [ "$#" -eq 3 ] || usage
  db=$2
  root=${3%/}
  scan=$root/mint/media
  [ -f "$db" ] || { echo "库文件不存在：$db" >&2; exit 1; }
  [ -d "$scan" ] || { echo "没有 $scan，先确认数据目录" >&2; exit 1; }
  sqlite3 -readonly "file:$db?mode=ro" "SELECT COUNT(*) FROM gen_files;" >/dev/null || { echo "库里没有 gen_files：$db" >&2; exit 1; }
  busy=$(sqlite3 -readonly "file:$db?mode=ro" "SELECT (SELECT COUNT(*) FROM gen_jobs WHERE state IN ('queued', 'dispatched', 'running')) + (SELECT COUNT(*) FROM mint_attempts WHERE state IN ('running', 'assembling'));") || {
    echo "读不了库：$db" >&2
    exit 1
  }
  if [ "$busy" != 0 ]; then
    echo "还有 $busy 个作业在排队、生成或交付，先停生成再来" >&2
    exit 3
  fi
else
  [ "$#" -eq 1 ] || usage
  db=''
  root=${1%/}
  scan=$root
  [ -d "$scan" ] || { echo "没有目录 $scan" >&2; exit 1; }
  backup=$root.bak-a69b
fi

tmp=''
trap '[ -z "$tmp" ] || rm -f "$tmp"' EXIT

stripped=0
kept=0
updated=0
orphan=0
while IFS= read -r -d '' file; do
  audio=$(ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 "$file" 2>/dev/null) || {
    echo "跳过，ffprobe 读不了：$file" >&2
    kept=$((kept + 1))
    continue
  }
  if [ -z "$audio" ]; then
    kept=$((kept + 1))
    continue
  fi
  if [ -z "$db" ]; then
    rel=${file#"$root"/}
    dest=$backup/$rel
    mkdir -p "$(dirname "$dest")"
    if [ -e "$dest" ]; then
      echo "备份已存在，保留：$dest"
    else
      cp -a "$file" "$dest"
    fi
  fi
  dir=$(dirname "$file")
  tmp=$(mktemp --tmpdir="$dir" .strip-audio-XXXXXX.mp4)
  ffmpeg -v error -y -i "$file" -map 0:v:0 -map_metadata 0 -c:v copy -an -movflags +faststart "$tmp"
  chmod --reference="$file" "$tmp"
  chown --reference="$file" "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$file"
  tmp=''
  stripped=$((stripped + 1))
  echo "去掉音轨：$file"
  if [ -n "$db" ]; then
    path=${file//\'/\'\'}
    rows=$(sqlite3 "$db" -cmd '.timeout 5000' "SELECT COUNT(*) FROM gen_files WHERE path = '$path';")
    if [ "$rows" = 0 ]; then
      echo "库里没有对应行：$file"
      orphan=$((orphan + 1))
      continue
    fi
    size=$(stat -c %s "$file")
    hash=$(sha256sum "$file" | cut -d' ' -f1)
    sqlite3 "$db" -cmd '.timeout 5000' "UPDATE gen_files SET bytes = $size, sha256 = '$hash' WHERE path = '$path';"
    written=$(sqlite3 "$db" -cmd '.timeout 5000' "SELECT COUNT(*) FROM gen_files WHERE path = '$path' AND bytes = $size AND sha256 = '$hash';")
    [ "$written" = "$rows" ] || { echo "元数据没写上：$file" >&2; exit 1; }
    updated=$((updated + 1))
  fi
done < <(find "$scan" -type f -name '*.mp4' -print0)

echo "去掉 $stripped 段音轨，$kept 段本来就静音或读不了"
if [ -n "$db" ]; then
  echo "更新 $updated 个文件的元数据，$orphan 个文件库里没有对应行"
else
  echo "改前的文件在 $backup"
fi
