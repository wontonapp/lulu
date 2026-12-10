#!/bin/bash
# Drives the real scripts/up.sh through its deploy prelude against stubs, then
# stops at the first build. Covers dependency recovery and link ordering.
# Old up.sh: UP=/tmp/up-old.sh bash scripts/up-deps.test.sh old
set -uo pipefail
unset ATELIER_LOCAL_ENV ATELIER_PUBLIC_CERT ATELIER_PUBLIC_CERT_KEY TENCENTCLOUD_DNS_ENV
HERE=$(cd "$(dirname "$0")" && pwd)
UP=${UP:-$HERE/up.sh}
if [ -n "${KEEP_DIR:-}" ]; then
  rm -rf "$KEEP_DIR"; T=$KEEP_DIR; mkdir -p "$T"
else
  T=$(mktemp -d "${TMPDIR:-/tmp}/up-deps.XXXXXX")
  trap 'rm -rf "$T"' EXIT
fi
repo=$T/repo
mkdir -p "$repo/scripts" "$repo/deploy" "$repo/bin" "$repo/data/run" \
  "$repo/apps/api" "$repo/apps/web" "$repo/apps/sandboxd" \
  "$repo/packages/shared" "$repo/packages/shared/src" "$repo/packages/storage" "$repo/packages/sandbox"
cp "$UP" "$repo/scripts/up.sh"
printf "export {}\n" > "$repo/packages/shared/src/index.ts"
printf "{}\n" > "$repo/packages/shared/tsconfig.json"
printf "{}\n" > "$repo/tsconfig.base.json"
cp "$HERE/public-enabled.sh" "$HERE/public-origins.sh" "$repo/scripts/"
: > "$repo/package-lock.json"
for key in ATELIER_DOMAIN ATELIER_APP_HOST ATELIER_APP_SHORT_HOST ATELIER_PREVIEW_HOST \
  ATELIER_LAN_APP_HOST ATELIER_LAN_PREVIEW_HOST ATELIER_FUNNEL_APP_HOST ATELIER_FUNNEL_PREVIEW_HOST \
  ATELIER_HOST_IP ATELIER_LAN_CIDR ATELIER_LAN_GATEWAY ATELIER_SANDBOX_DNS \
  ATELIER_MODEL_BASE_URL ATELIER_MODEL ATELIER_MODEL_KEY_FILE ATELIER_GEN_BACKENDS ATELIER_IMAGE_BACKENDS \
  ATELIER_CONFIG_DIR ATELIER_DNS_ENV ATELIER_FRP_ENV ATELIER_SSH_CONFIG ATELIER_TUNNEL_HOST \
  ATELIER_RUN_ROOT ATELIER_DEFAULTS_DIR ATELIER_POTIONS_DIR ATELIER_BACKUP_DIR ATELIER_ALERT_FILE \
  ATELIER_PROD_TLS_DIR ATELIER_QA_OUT; do printf '%s=x\n' "$key"; done > "$repo/deploy/local.env"
echo 'PUBLIC_ENABLED=0' >> "$repo/deploy/local.env"

cat > "$repo/scripts/busy-check.sh" <<'STUB'
#!/bin/bash
exit 0
STUB
cat > "$repo/scripts/secrets.sh" <<'STUB'
#!/bin/bash
exit 0
STUB
cat > "$repo/scripts/preview-sources.sh" <<'STUB'
#!/bin/bash
case "$1" in csp) echo 'default-src self' ;; funnel) echo 'set $zing_preview x;' ;; esac
STUB
cat > "$repo/bin/node" <<'STUB'
#!/bin/bash
exit 0
STUB
cat > "$repo/bin/curl" <<'STUB'
#!/bin/bash
exit 0
STUB
cat > "$repo/bin/corepack" <<'STUB'
#!/bin/bash
[ "$1" = npm ] && shift
exec "$TEST_NPM" "$@"
STUB
cat > "$repo/bin/npm" <<'STUB'
#!/bin/bash
printf '%s\n' "$*" >> "$TEST_NPM_LOG"
if [ "$1" = ci ]; then
  [ -e node_modules/@cellar/api ] || [ -L node_modules/@cellar/api ] && echo before >> "$TEST_NPM_BEFORE"
  [ -z "${FAIL_CI:-}" ] || exit 7
  mkdir -p node_modules/.bin
  touch node_modules/.package-lock.json
  for b in tsc esbuild tsx vite vitest; do [ "${INCOMPLETE_CI:-}" = 1 ] && [ "$b" = esbuild ] && continue; printf '#!/bin/sh\n' > "node_modules/.bin/$b"; chmod +x "node_modules/.bin/$b"; done
  exit 0
fi
# First build after dependencies: stop before real tsc/esbuild.
exit 42
STUB
chmod +x "$repo/bin/"* "$repo/scripts/busy-check.sh" "$repo/scripts/secrets.sh" "$repo/scripts/preview-sources.sh"
export PATH="$repo/bin:$PATH" TEST_NPM="$repo/bin/npm" TEST_NPM_LOG="$T/npm.log" TEST_NPM_BEFORE="$T/before.log" PUBLIC_ENABLED=0

hash=$( cd "$repo" && sha256sum package-lock.json | cut -d' ' -f1 )
echo "$hash" > "$repo/data/run/deployed.lock.sha256"
fail=0
ok() { echo "ok   $*"; }
no() { echo "FAIL $*"; fail=1; }

make_partial() {
  mkdir -p "$repo/node_modules/@cellar" "$repo/node_modules/.vitest-cache"
  ln -s ../../apps/api "$repo/node_modules/@cellar/api"
}
make_complete() {
  mkdir -p "$repo/node_modules/.bin"
  touch "$repo/node_modules/.package-lock.json"
  for b in tsc esbuild tsx vite vitest; do printf '#!/bin/sh\n' > "$repo/node_modules/.bin/$b"; chmod +x "$repo/node_modules/.bin/$b"; done
}
run() {
  rm -f "$T/npm.log" "$T/before.log"
  if ( cd "$repo" && bash scripts/up.sh ) > "$T/out.log" 2>&1; then code=0; else code=$?; fi
}
assert_ordered_links() {
  local allow_before=${1:-0}
  [ "$code" = 42 ] || { cat "$T/out.log"; return 1; }
  [ "$(cat "$T/npm.log" 2>/dev/null | wc -l)" -eq 2 ] || return 1
  [ "$(sed -n 1p "$T/npm.log")" = "ci --include=dev --no-audit --no-fund" ] || return 1
  [ "$allow_before" = 1 ] || [ ! -e "$T/before.log" ] || return 1
  for pair in '@cellar/api:../../apps/api' '@cellar/web:../../apps/web' '@cellar/shared:../../packages/shared' '@atelier/storage:../../packages/storage' '@atelier/sandboxd:../../apps/sandboxd' '@atelier/sandbox:../../packages/sandbox'; do
    [ "$(readlink "$repo/node_modules/${pair%%:*}")" = "${pair#*:}" ] || return 1
  done
}

if [ "${1:-}" = old ]; then
  run
  [ "$code" = 1 ] && ok "旧 up.sh 在缺 node_modules 时失败" || no "旧 up.sh 退出 $code，不是 1"
  grep -q "ln: failed to create symbolic link" "$T/out.log" && ok "旧 up.sh 确实死在 ln" || no "旧 up.sh 不是死在 ln"
  [ ! -e "$T/npm.log" ] && ok "旧 up.sh 没走到 npm ci" || no "旧 up.sh 竟然调了 npm"
  [ ! -e "$repo/node_modules/@cellar/api" ] && ok "旧 up.sh 没建链接" || no "旧 up.sh 建了链接"
  exit "$fail"
fi

# 1) 缺失 node_modules。
run
assert_ordered_links && ok "缺失目录：先装再建链接" || no "缺失目录没恢复（exit $code）"

# 2) 空 node_modules。
rm -rf "$repo/node_modules"; mkdir "$repo/node_modules"
run
assert_ordered_links && ok "空目录：先装再建链接" || no "空目录没恢复（exit $code）"

# 3) 残缺 node_modules：只有旧缓存和工作区链接，sha 却一致。
rm -rf "$repo/node_modules"; make_partial
run
assert_ordered_links 1 && ok "残缺目录：靠 .package-lock 和 .bin 判残缺并重装" || no "残缺目录被误判为完整（exit $code）"

# 4) 完整 node_modules，但锁文件 sha 变了。
rm -rf "$repo/node_modules"; make_complete; echo bad > "$repo/data/run/deployed.lock.sha256"
run
assert_ordered_links && ok "锁文件变化：强制重装" || no "锁文件变化没重装（exit $code）"
echo "$hash" > "$repo/data/run/deployed.lock.sha256"

# 5) 完整 node_modules、sha 一致：跳过 npm，仍检查并修链接。
rm -f "$repo/node_modules/@cellar/api"
run
[ "$code" = 42 ] && [ "$(cat "$T/npm.log" 2>/dev/null | wc -l)" -eq 1 ] && [ "$(sed -n 1p "$T/npm.log")" = "run build -w @cellar/shared" ] && [ -L "$repo/node_modules/@cellar/api" ] && ok "完整且未变：跳过 npm，仍补链接" || no "完整时误装或没补链接（exit $code）"

# 6) npm ci 失败：非零退出，不建链接。
rm -rf "$repo/node_modules"
FAIL_CI=1 run
[ "$code" = 7 ] && [ ! -e "$repo/node_modules/@cellar/api" ] && [ ! -L "$repo/node_modules/@cellar/api" ] && ok "npm ci 失败：退出 7，不建链接" || no "安装失败处理不对（exit $code）"

# 7) 缺 package-lock：算 sha 时非零退出，不误跳过。
rm -rf "$repo/node_modules"; mv "$repo/package-lock.json" "$T/package-lock.json"
run
[ "$code" != 0 ] && [ ! -e "$T/npm.log" ] && ok "缺 package-lock：显式失败" || no "缺锁文件没有失败（exit $code）"
mv "$T/package-lock.json" "$repo/package-lock.json"

# 8) npm ci 返回 0，但装完仍缺 esbuild：复验报错退出，不建链接。
rm -rf "$repo/node_modules"
INCOMPLETE_CI=1 run
[ "$code" = 1 ] && grep -q "依赖安装后仍不完整" "$T/out.log" && [ ! -e "$repo/node_modules/@cellar/api" ] && [ ! -L "$repo/node_modules/@cellar/api" ] && ok "装完仍缺：报错退出，不建链接" || no "复验缺失处理不对（exit $code）"

# 9) 完整依赖只缺 vite：也必须重装。
rm -rf "$repo/node_modules"; make_complete; rm "$repo/node_modules/.bin/vite"
run
assert_ordered_links && ok "独缺 vite：重装并重建链接" || no "独缺 vite 没重装（exit $code）"

[ "$fail" = 0 ] && echo PASS
exit "$fail"
