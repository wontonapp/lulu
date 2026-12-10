#!/bin/bash
# Disable finished test accounts through the admin API, so sessions, live
# streams, schedules and cobuild hooks take their normal disable path.
#
#   scripts/disable-test-users.sh <line>-check- [--dry-run]
#   scripts/disable-test-users.sh <line>-test-  [--dry-run]
#
# Prefixes must end in `-check-` or `-test-`. Only enabled members are touched;
# more than 20 at once is refused. The ops API key is read from its file and
# only travels in the request header.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
BASE=${ATELIER_API_BASE:-http://127.0.0.1:3026}
BASE=${BASE%/}
KEY_FILE=${ATELIER_API_KEY_FILE:-$ROOT/secrets/api.key}
PREFIX=${1:-}
MODE=${2:-}
USAGE='用法：disable-test-users.sh <线名>-check-|<线名>-test- [--dry-run]'

[ "$#" -le 2 ] || { echo "参数过多；$USAGE" >&2; exit 2; }
[ -n "$PREFIX" ] || {
  echo "用法：disable-test-users.sh <线名>-check-|<线名>-test- [--dry-run]" >&2
  exit 2
}
[[ "$PREFIX" =~ ^[a-z0-9]+(-[a-z0-9]+)*-(check|test)-$ ]] || {
  echo "前缀要形如 <线名>-check- 或 <线名>-test-：$PREFIX" >&2
  exit 2
}
[ "$MODE" = '' ] || [ "$MODE" = '--dry-run' ] || {
  echo "只认 --dry-run，不认：$MODE" >&2
  exit 2
}
[ -e "$KEY_FILE" ] || { echo "没权限：缺 API key 文件 $KEY_FILE" >&2; exit 4; }
[ -r "$KEY_FILE" ] || { echo "没权限：读不了 $KEY_FILE" >&2; exit 4; }
KEY=$(tr -d '\r\n' < "$KEY_FILE")
[ -n "$KEY" ] || { echo "没权限：API key 文件为空：$KEY_FILE" >&2; exit 4; }
[[ "$KEY" != *["'\\"]* ]] || { echo "没权限：API key 格式异常：$KEY_FILE" >&2; exit 4; }

# The key only goes through curl's stdin config, never argv. Bodies are literal
# --data, so -K - keeps them apart.
api_call() {
  local method=$1 path=$2 data=${3-} raw code body
  local args=(-sS --max-time 15 --noproxy '*' -K - -X "$method" -w '\n%{http_code}')
  [ -z "$data" ] || args+=(-H 'content-type: application/json' --data "$data")
  if ! raw=$(printf 'header = "x-api-key: %s"\n' "$KEY" | curl "${args[@]}" "$BASE$path"); then
    echo "连不上 API（$BASE）" >&2
    exit 3
  fi
  code=${raw##*$'\n'}
  body=${raw%$'\n'*}
  case "$code" in
    000) echo "连不上 API（$BASE）" >&2; exit 3 ;;
    401 | 403) echo "没权限：API 返回 HTTP $code，检查 $KEY_FILE" >&2; exit 4 ;;
    2??) printf '%s' "$body" ;;
    *) echo "API 出错：$method $path 返回 HTTP $code" >&2; exit 1 ;;
  esac
}

users=$(api_call GET /api/admin/users)

targets=$(printf '%s' "$users" | PREFIX="$PREFIX" node -e '
let raw = ""
process.stdin.on("data", (c) => { raw += c })
process.stdin.on("end", () => {
  const users = JSON.parse(raw).users
  for (const user of users) {
    if (user.role === "member" && !user.systemKind && !user.disabled && user.username.startsWith(process.env.PREFIX)) {
      process.stdout.write(`${user.id}\t${user.username}\n`)
    }
  }
})
')

if [ -z "$targets" ]; then
  echo "没有要停用的启用中成员：$PREFIX"
  exit 0
fi

count=$(printf '%s\n' "$targets" | wc -l | tr -d ' ')
echo "要停用 $count 个用户："
printf '%s\n' "$targets" | cut -f2 | sed 's/^/  /'
if [ "$count" -gt 20 ]; then
  echo "超过 20 个，先收窄前缀再跑" >&2
  exit 1
fi
[ "$MODE" != '--dry-run' ] || exit 0

while IFS=$'\t' read -r id username; do
  if api_call PATCH "/api/admin/users/$id" '{"disabled":true}' >/dev/null; then
    echo "  停用 $username"
  else
    echo "停用 $username 失败（之前停用的保留）" >&2
    exit 1
  fi
done <<<"$targets"
