#!/bin/bash
# Behavior test for disable-test-users.sh. Starts a throwaway instance (local
# mode), creates members over the public register route, and checks dry-run,
# role filtering, the 20-user cap and the resulting disabled flags.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")" && pwd)
RUN_ROOT=$(mktemp -d)
tmp=$(mktemp -d)
export tmp
NAME="r73-disable-test-$$"
export INSTANCE_RUN_ROOT=$RUN_ROOT
trap '"$ROOT/instance.sh" down "$NAME" >/dev/null 2>&1 || true; rm -rf "$RUN_ROOT" "$tmp"' EXIT

PUBLIC_ENABLED=0 "$ROOT/instance.sh" up "$NAME" --build >/dev/null
DIR=$RUN_ROOT/$NAME-run
BASE=http://127.0.0.1:$(cat "$DIR/api.port")
export ATELIER_API_BASE=$BASE ATELIER_API_KEY_FILE=$DIR/api.key
SUFFIX=$(date +%s)
PREFIX="r73-$SUFFIX-test-"
BULK="r73-$SUFFIX-check-"

api_call() {
  local method=$1 path=$2 data=${3-} raw code body
  local args=(-fsS --max-time 10 --noproxy '*' -K - -X "$method" -w '\n%{http_code}')
  [ -z "$data" ] || args+=(-H 'content-type: application/json' --data "$data")
  raw=$(printf 'header = "x-api-key: %s"\n' "$(cat "$DIR/api.key")" | curl "${args[@]}" "$BASE$path")
  code=${raw##*$'\n'}; body=${raw%$'\n'*}
  [ "$code" = 200 ] || [ "$code" = 201 ] || { echo "HTTP $code: $body" >&2; return 1; }
  printf '%s' "$body"
}
register() { api_call POST /api/auth/register "{\"username\":\"$1\",\"password\":\"disable-test-pass\"}" >/dev/null; }
members() { api_call GET /api/admin/users | PREFIX="$1" node -e 'let r="";process.stdin.on("data",c=>r+=c).on("end",()=>{for(const u of JSON.parse(r).users)if(u.username.startsWith(process.env.PREFIX))console.log(`${u.username}\t${u.role}\t${u.disabled}`)})'; }

fail=0

# Two members under a test prefix plus an admin that must be skipped.
OUTSIDE="zz-$SUFFIX-misc-x"
ADMIN="${PREFIX}lead"
register "${PREFIX}one"
register "${PREFIX}two"
register "$OUTSIDE"
register "$ADMIN"
ADMIN_ID=$(api_call GET /api/admin/users | U="$ADMIN" node -e 'let r="";process.stdin.on("data",c=>r+=c).on("end",()=>process.stdout.write(JSON.parse(r).users.find(u=>u.username===process.env.U).id))')
api_call PATCH "/api/admin/users/$ADMIN_ID" '{"role":"admin"}' >/dev/null

quiet=$("$ROOT/disable-test-users.sh" "$PREFIX" --dry-run)
printf '%s\n' "$quiet" | grep -qx "  ${PREFIX}one" && printf '%s\n' "$quiet" | grep -qx "  ${PREFIX}two" \
  && ! printf '%s\n' "$quiet" | grep -q "${PREFIX}lead" \
  && [ "$(members "$PREFIX" | awk -F '\t' '$2=="member" && $3=="false"' | wc -l | tr -d ' ')" = 2 ] \
  && echo "ok   dry-run lists only members and does not disable" || { echo "FAIL dry-run/role filter"; fail=1; }

"$ROOT/disable-test-users.sh" "$PREFIX" >/dev/null
[ "$(members "$PREFIX" | awk -F '\t' '$2=="member" && $3=="true"' | wc -l | tr -d ' ')" = 2 ] \
  && [ "$(members "$PREFIX" | awk -F '\t' '$2=="admin" && $3=="false"' | wc -l | tr -d ' ')" = 1 ] \
  && members "$OUTSIDE" | grep -q $'\tmember\tfalse$' \
  && echo "ok   members disabled, admin and outside kept" || { echo "FAIL disable result"; fail=1; }

for i in $(seq 1 21); do register "${BULK}$i"; done
if out=$("$ROOT/disable-test-users.sh" "$BULK" 2>&1); then
  echo "FAIL 21 users accepted"; fail=1
else
  printf '%s' "$out" | grep -q '超过 20 个' && echo "ok   21 users refused" || { echo "FAIL wrong cap error"; fail=1; }
fi
[ "$(members "$BULK" | awk -F '\t' '$3=="false"' | wc -l | tr -d ' ')" = 21 ] \
  && echo "ok   21 refused users stay enabled" || { echo "FAIL cap disabled some"; fail=1; }
# Already-disabled users do not count towards the cap.
for i in $(seq 1 20); do
  id=$(api_call GET /api/admin/users | ID="${BULK}$i" node -e 'let r="";process.stdin.on("data",c=>r+=c).on("end",()=>process.stdout.write(JSON.parse(r).users.find(u=>u.username===process.env.ID).id))')
  api_call PATCH "/api/admin/users/$id" '{"disabled":true}' >/dev/null
done
[ "$(members "$BULK" | awk -F '\t' '$3=="false"' | wc -l | tr -d ' ')" = 1 ] \
  && echo "ok   setup left exactly one enabled" || { echo "FAIL setup remaining count"; fail=1; }
out=$("$ROOT/disable-test-users.sh" "$BULK" 2>&1)
if printf '%s' "$out" | grep -q '要停用 1 个'; then
  [ "$(members "$BULK" | awk -F '\t' '$3=="false"' | wc -l | tr -d ' ')" = 0 ] \
    && echo "ok   disabled users skipped and last one stopped" || { echo "FAIL remaining bulk user"; fail=1; }
else
  echo "FAIL disabled users counted: $out"; fail=1
fi

if "$ROOT/disable-test-users.sh" nope- >/dev/null 2>&1; then echo "FAIL bad prefix accepted"; fail=1; else echo "ok   bad prefix refused"; fi
if "$ROOT/disable-test-users.sh" "${PREFIX}none-check-" | grep -q '没有要停用'; then echo "ok   no-match prefix is a valid prefix"; else echo "FAIL no-match prefix"; fail=1; fi

# Error classes and key handling.
if "$ROOT/disable-test-users.sh" "$PREFIX" '' extra >/dev/null 2>&1; then echo "FAIL extra arg"; fail=1; else echo "ok   extra arg refused"; fi
if "$ROOT/disable-test-users.sh" "$PREFIX" --bad >/dev/null 2>&1; then echo "FAIL unknown flag"; fail=1; else echo "ok   unknown flag refused"; fi
printf 'wrong-key\n' >"$tmp/wrong.key"
if out=$(ATELIER_API_KEY_FILE="$tmp/wrong.key" "$ROOT/disable-test-users.sh" "$PREFIX" --dry-run 2>&1); then echo "FAIL wrong key"; fail=1; else [ "$?" = 4 ] && printf '%s' "$out" | grep -q '没权限' && echo "ok   wrong key is permissions" || { echo "FAIL wrong key class"; fail=1; }; fi
cp "$DIR/api.key" "$tmp/unreadable.key"; chmod 000 "$tmp/unreadable.key"
if out=$(ATELIER_API_KEY_FILE="$tmp/unreadable.key" "$ROOT/disable-test-users.sh" "$PREFIX" --dry-run 2>&1); then echo "FAIL unreadable key"; fail=1; else [ "$?" = 4 ] && printf '%s' "$out" | grep -q '没权限' && echo "ok   unreadable key is permissions" || { echo "FAIL unreadable key class"; fail=1; }; fi
if out=$(ATELIER_API_BASE=http://127.0.0.1:1 "$ROOT/disable-test-users.sh" "$PREFIX" --dry-run 2>&1); then echo "FAIL unreachable API"; fail=1; else [ "$?" = 3 ] && printf '%s' "$out" | grep -q '连不上 API' && echo "ok   unreachable API is connect error" || { echo "FAIL connect class"; fail=1; }; fi
mkdir -p "$tmp/bin"
cat >"$tmp/bin/curl" <<'STUB'
#!/bin/bash
cat >"$tmp/curl-stdin"
printf '%s\n' "$*" >>"$tmp/curl-argv"
printf '{"users":[]}\n200'
STUB
chmod +x "$tmp/bin/curl"
: >"$tmp/curl-argv"
if out=$(PATH="$tmp/bin:$PATH" "$ROOT/disable-test-users.sh" "$PREFIX" --dry-run 2>&1); then
  key=$(cat "$DIR/api.key")
  ! printf '%s' "$out" | grep -qF "$key" && ! grep -qF "$key" "$tmp/curl-argv" \
    && grep -qF 'x-api-key:' "$tmp/curl-stdin" \
    && echo "ok   key absent from output and argv, present on stdin" || { echo "FAIL key visibility"; fail=1; }
else
  echo "FAIL stubbed curl run"; fail=1
fi

[ "$fail" = 0 ] && echo PASS
exit "$fail"
