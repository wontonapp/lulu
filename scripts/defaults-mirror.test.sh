#!/bin/bash
# A sourced api.env can leave ZING_DEFAULTS_DIR pointing at data/defaults and
# the copy deletes that before reading. Run the mirror twice with the mirror in
# the environment and prove the sources survive.
set -uo pipefail
cd "$(dirname "$0")/.."
ROOT_SRC=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

mkdir -p "$tmp/src/characters/one" "$tmp/src/potions/two" "$tmp/src/ui" "$tmp/root/data/defaults"
printf '角色' > "$tmp/src/characters/one/README.md"
printf '药水' > "$tmp/src/potions/two/README.md"
printf '旧镜像' > "$tmp/root/data/defaults/README"
for file in mint-entry-character.mp4 mint-entry-character-poster.png mint-entry-transform.mp4 mint-entry-transform-poster.png; do printf 'ui' > "$tmp/src/ui/$file"; done

export ATELIER_DEFAULTS_DIR="$tmp/src/characters"
export ATELIER_POTIONS_DIR="$tmp/src/potions"
export ZING_DEFAULTS_DIR="$tmp/root/data/defaults/characters"
export ZING_DEFAULT_POTIONS_DIR="$tmp/root/data/defaults/potions"
expand_home() { local value=$1; printf '%s' "${value/#\~/$HOME}"; }
eval "$(sed -n '/^# UI entry assets/,/^echo "== default characters"/p' "$ROOT_SRC/scripts/up.sh")"

ROOT=$tmp/root
cd "$ROOT"
mirror_defaults
mirror_defaults

fail=0
[ -f "$ATELIER_DEFAULTS_DIR/one/README.md" ] || { echo "FAIL source characters removed"; fail=1; }
[ -f "$ATELIER_POTIONS_DIR/two/README.md" ] || { echo "FAIL source potions removed"; fail=1; }
[ "$(cat "$ROOT/data/defaults/characters/one/README.md" 2>/dev/null)" = '角色' ] || { echo "FAIL characters not mirrored"; fail=1; }
[ "$(cat "$ROOT/data/defaults/potions/two/README.md" 2>/dev/null)" = '药水' ] || { echo "FAIL potions not mirrored"; fail=1; }
[ ! -f "$ROOT/data/defaults/characters/README" ] || { echo "FAIL old mirror leaked into source copy"; fail=1; }
[ -f "$ROOT/data/defaults/ui/mint-entry-character.mp4" ] || { echo "FAIL ui not mirrored"; fail=1; }
export ATELIER_DEFAULTS_DIR="$ROOT/data/defaults/characters"
if message=$(mirror_defaults 2>&1); then echo "FAIL mirror accepted a source inside data/defaults"; fail=1; fi
case "$message" in *'不能放在 data/defaults'*) ;; *) echo "FAIL guard did not explain itself: $message"; fail=1 ;; esac
[ -f "$ATELIER_DEFAULTS_DIR/one/README.md" ] || { echo "FAIL guarded source was removed"; fail=1; }
rm "$tmp/src/ui/mint-entry-transform.mp4"
if message=$(check_ui_assets 2>&1); then echo "FAIL missing ui accepted"; fail=1; fi
case "$message" in *mint-entry-transform.mp4*) ;; *) echo "FAIL missing path not named"; fail=1 ;; esac
[ "$fail" = 0 ] && echo PASS
exit "$fail"
