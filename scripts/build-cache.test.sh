#!/bin/bash
# A second checkout shares node_modules with this one. Its API build must not be
# able to make this checkout's tsc skip emitting a changed file. Everything runs
# in a temp root; the caller's checkout is only read.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TSC="$ROOT/node_modules/.bin/tsc"

# Two throwaway worktrees and one temp node_modules they both link to. Only
# third-party packages are read-only links into the caller's node_modules.
mkdir -p "$TMP/node_modules/@cellar" "$TMP/node_modules/@atelier" "$TMP/deps/packages"
for entry in "$ROOT/node_modules"/*; do
  [ -e "$entry" ] || continue
  name=$(basename "$entry")
  [ "$name" = @cellar ] && continue
  [ "$name" = @atelier ] && continue
  if [[ "$name" == @* ]]; then
    mkdir -p "$TMP/node_modules/$name"
    for child in "$entry"/*; do
      [ -e "$child" ] || continue
      ln -s "$child" "$TMP/node_modules/$name/$(basename "$child")"
    done
  else
    ln -s "$entry" "$TMP/node_modules/$name"
  fi
done
if [ -d "$ROOT/apps/api/node_modules" ]; then
  for entry in "$ROOT/apps/api/node_modules"/*; do
    [ -e "$entry" ] || continue
    name=$(basename "$entry")
    if [[ "$name" == @* ]]; then
      mkdir -p "$TMP/node_modules/$name"
      for child in "$entry"/*; do
        [ -e "$child" ] || continue
        ln -sfn "$child" "$TMP/node_modules/$name/$(basename "$child")"
      done
    else
      ln -sfn "$entry" "$TMP/node_modules/$name"
    fi
  done
fi
cp -a packages/shared packages/storage "$TMP/deps/packages/"
rm -rf "$TMP/deps/packages/shared/dist" "$TMP/deps/packages/storage/dist"
cp tsconfig.base.json "$TMP/deps/"
ln -s "$TMP/deps/packages/shared" "$TMP/node_modules/@cellar/shared"
ln -s "$TMP/deps/packages/storage" "$TMP/node_modules/@atelier/storage"
(cd "$TMP/deps" && "$TSC" -p packages/shared/tsconfig.json && "$TSC" -p packages/storage/tsconfig.json)

for worktree in a b; do
  mkdir -p "$TMP/$worktree/apps"
  cp -a apps/api apps/sandboxd "$TMP/$worktree/apps/"
  rm -rf "$TMP/$worktree/apps/api/dist" "$TMP/$worktree/apps/api/node_modules" \
    "$TMP/$worktree/apps/sandboxd/dist" "$TMP/$worktree/apps/sandboxd/node_modules"
  ln -s "$TMP/node_modules" "$TMP/$worktree/node_modules"
  cp tsconfig.base.json "$TMP/$worktree/"
done

if [ "${SKIP_STATIC:-0}" != 1 ]; then
  # Static guard: emitting, incremental configs keep their cache with their output.
  check_config() {
    "$TSC" --showConfig -p "$1" | node -e '
      const fs = require("node:fs")
      const path = require("node:path")
      const config = path.resolve(process.argv[1])
      const options = JSON.parse(fs.readFileSync(0, "utf8")).compilerOptions
      if (options.noEmit === true || options.incremental !== true) process.exit(0)
      if (!options.outDir) {
        console.error(`${config}: emitting config has no outDir`)
        process.exit(1)
      }
      const info = path.resolve(path.dirname(config), options.tsBuildInfoFile ?? "tsconfig.tsbuildinfo")
      const out = path.resolve(path.dirname(config), options.outDir)
      if (!info.startsWith(`${out}${path.sep}`)) {
        console.error(`${config}: build info is outside ${out}: ${info}`)
        process.exit(1)
      }
    ' "$1"
  }
  for config in apps/api/tsconfig.build.json apps/sandboxd/tsconfig.json; do check_config "$TMP/a/$config"; done
  for config in packages/shared/tsconfig.json packages/storage/tsconfig.json; do check_config "$TMP/deps/$config"; done

fi

# Start a with current output; then only the injected probe can prove a rebuild.
(cd "$TMP/a" && "$TSC" -p apps/api/tsconfig.build.json)
cp "$TMP/a/apps/api/src/connectors/runtime-constraints.json" "$TMP/a/apps/api/dist/connectors/"
printf '\nexport const BUILD_CACHE_PROBE = 1\n' >> "$TMP/a/apps/api/src/mint/items.ts"
printf '\nexport const BUILD_CACHE_PROBE = 1\n' >> "$TMP/b/apps/api/src/mint/items.ts"

# The other checkout records the changed input as built in the shared cache.
(cd "$TMP/b" && "$TSC" -p apps/api/tsconfig.build.json)
grep -q BUILD_CACHE_PROBE "$TMP/b/apps/api/dist/mint/items.js" || {
  echo "other checkout did not emit the probe" >&2
  exit 1
}

# The first checkout still has the old output and must emit the probe as well.
(cd "$TMP/a" && "$TSC" -p apps/api/tsconfig.build.json)
grep -q BUILD_CACHE_PROBE "$TMP/a/apps/api/dist/mint/items.js" || {
  echo "first checkout skipped a changed file after the other checkout built" >&2
  exit 1
}
echo "build cache isolated: pass"
