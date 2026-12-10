#!/usr/bin/env bash
# Vite wipes dist/assets on every build. Open pages keep asking for the chunks
# their old shell names, and the Service Worker is in prompt mode, so a missing
# file means a reload loop. Keep recently shipped assets across builds.
#
#   keep-web-assets.sh save <archive> <dist-assets>
#   keep-web-assets.sh restore <archive> <dist-assets>
#   keep-web-assets.sh build <archive> <dist-assets> -- <npm> run build -w ...
set -euo pipefail
ACTION=${1:-}
ARCHIVE=${2:-}
DIST=${3:-}
usage() { echo "用法：keep-web-assets.sh save|restore|build …" >&2; exit 2; }
[ -n "$ACTION" ] && [ -n "$ARCHIVE" ] && [ -n "$DIST" ] || usage

save() {
  [ -d "$DIST" ] || return 0
  mkdir -p "$ARCHIVE"
  cp -a "$DIST"/. "$ARCHIVE"/
}

restore() {
  [ -d "$ARCHIVE" ] || return 0
  find "$ARCHIVE" -type f -mtime +7 -delete
  find "$ARCHIVE" -mindepth 1 -type d -empty -delete
  mkdir -p "$DIST"
  cp -a --update=none "$ARCHIVE"/. "$DIST"/
}

case "$ACTION" in
  save) save ;;
  restore) restore ;;
  build)
    shift 3
    [ "${1:-}" = "--" ] && shift
    [ $# -gt 0 ] || usage
    save
    rc=0
    "$@" || rc=$?
    restore
    exit "$rc"
    ;;
  *) usage ;;
esac
