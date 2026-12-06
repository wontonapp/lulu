#!/bin/bash
# Behaviour check over the simulated relay: office vs public vs LAN, real IP
# visibility, SSE, WebSocket, upload, download and the preview name.
# Run e2e/relay-sim.sh up first. Exits non-zero on the first mismatch.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
WORK=${RELAY_SIM_DIR:-/tmp/a24-relay}
H=https://zing.atelier.test:17443
P=https://page.atelier.test:17443
RES=(--resolve zing.atelier.test:17443:127.0.0.1 --resolve page.atelier.test:17443:127.0.0.1)
OFFICE=(--interface 127.0.0.1)
PUBLIC=(--interface 127.0.0.2)
PW=password-123
SFX=$(date +%s)

req() { curl -sk "${RES[@]}" "$@"; }
fail() { echo "FAIL $*" >&2; exit 1; }
expect() { local want=$1; shift; local got; got=$(req -o /dev/null -w '%{http_code}' "$@"); [ "$got" = "$want" ] || fail "$want != $got: $*"; }

echo "== office"
got=$(req "${OFFICE[@]}" "$H/api/source"); [ "$got" = '{"source":"office"}' ] || fail "office source: $got"
expect 201 -H 'content-type: application/json' -d "{\"username\":\"checkuser$SFX\",\"password\":\"password-123\"}" "$H/api/auth/register"
expect 200 -H 'content-type: application/json' -d "{\"username\":\"checkuser$SFX\",\"password\":\"password-123\"}" "$H/api/auth/login"

echo "== public"
got=$(req "${PUBLIC[@]}" "$H/api/source"); [ "$got" = '{"source":"public"}' ] || fail "public source: $got"
got=$(req "${PUBLIC[@]}" -H 'x-zing-source: lan' "$H/api/source"); [ "$got" = '{"source":"public"}' ] || fail "spoofed header: $got"
expect 201 -H 'content-type: application/json' -d "{\"username\":\"otheruser$SFX\",\"password\":\"password-123\"}" "$H/api/auth/register"
# A client-supplied address must not turn the health page into the office view.
if req "${PUBLIC[@]}" -H 'x-real-ip: 127.0.0.1' "$H/healthz" | grep -q egressIp; then fail "public health leaked office fields"; fi
expect 200 -H 'content-type: application/json' -d "{\"username\":\"checkuser$SFX\",\"password\":\"password-123\"}" "$H/api/auth/login"

echo "== lan"
got=$(curl -s http://127.0.0.1:18020/api/source)
[ "$got" = '{"source":"lan"}' ] || fail "lan source: $got"
got=$(curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -d "{\"username\":\"lanuser$SFX\",\"password\":\"password-123\"}" http://127.0.0.1:18020/api/auth/register)
[ "$got" = 201 ] || fail "lan register: $got"
expect 200 --resolve lan.zing.atelier.test:18453:127.0.0.1 https://lan.zing.atelier.test:18453/api/direct/ping
got=$(curl -sk --resolve lan.zing.atelier.test:18453:127.0.0.1 https://lan.zing.atelier.test:18453/api/source)
[ "$got" = '{"error":{"code":"direct_only","message":"这个地址只给直连用"}}' ] || fail "direct leak: $got"

echo "== login cookie and task"
JAR=$(mktemp)
curl -sk "${RES[@]}" "${PUBLIC[@]}" -c "$JAR" -H 'content-type: application/json' \
  -d "{\"username\":\"checkuser$SFX\",\"password\":\"password-123\"}" "$H/api/auth/login" >/dev/null
TASK=$(curl -sk "${RES[@]}" "${PUBLIC[@]}" -b "$JAR" -H 'content-type: application/json' -d '{"prompt":"hello"}' "$H/api/tasks" | sed -n 's/.*"id":"\([0-9a-f-]*\)".*/\1/p' | head -1)
[ -n "$TASK" ] || fail "task create"
USER=$(curl -sk "${RES[@]}" "${PUBLIC[@]}" -b "$JAR" "$H/api/auth/me" | sed -n 's/.*"id":"\([0-9a-f-]*\)".*/\1/p')
[ -n "$USER" ] || fail "me"

echo "== cookie names and grant scope"
LOGIN=$(req "${PUBLIC[@]}" -D- -o /dev/null -H 'content-type: application/json' -d "{\"username\":\"checkuser$SFX\",\"password\":\"password-123\"}" "$H/api/auth/login")
echo "$LOGIN" | grep -qi '^set-cookie: __Host-atelier\.session_token=' || fail "https login not __Host-"
req "${PUBLIC[@]}" -b "$JAR" -X PUT -H 'content-type: text/plain' --data 'x' "$H/api/tasks/$TASK/files/content?path=public/index.html" -o /dev/null
URL=$(curl -sk "${RES[@]}" "${PUBLIC[@]}" -b "$JAR" -H 'content-type: application/json' -d '{}' "$H/api/tasks/$TASK/preview" | grep -o '"url":"[^"]*"' | cut -d'"' -f4)
[ -n "$URL" ] || fail "preview mint"
echo "$URL" | grep -qE '/p/[^/]+/[0-9]+\.[^/]+/[^/]+' || fail "preview url is not a path grant: $URL"
GRANT=$(req "${PUBLIC[@]}" -D- -o /dev/null "${URL/https:\/\/page.atelier.test/https:\/\/page.atelier.test:17443}")
echo "$GRANT" | grep -qi '^x-preview-via: disk' || fail "grant not served from disk"

echo "== CORS only on the ticket lane"
PREVIEW_HEAD=$(req "${PUBLIC[@]}" -D- -o /dev/null -H 'origin: https://page.atelier.test' -b "$JAR" "$H/api/tasks")
echo "$PREVIEW_HEAD" | grep -qi 'access-control-allow-origin' && fail "preview origin got CORS"
echo "$PREVIEW_HEAD" | grep -qi 'access-control-allow-credentials' && fail "credentials still advertised"
LANE_HEAD=$(curl -sk --resolve lan.zing.atelier.test:18453:127.0.0.1 -D- -o /dev/null -H 'origin: https://zing.atelier.test' -H 'x-zing-ticket: garbage' https://lan.zing.atelier.test:18453/healthz | tr -d '\r')
COUNT=$(echo "$LANE_HEAD" | grep -ci '^access-control-allow-origin:')
[ "$COUNT" = 1 ] || fail "lane ACAO count $COUNT"
echo "$LANE_HEAD" | grep -qi '^access-control-allow-origin: https://zing.atelier.test$' || fail "lane ACAO value"
LANE_4XX=$(curl -sk --resolve lan.zing.atelier.test:18453:127.0.0.1 -D- -o /dev/null -X POST -H 'origin: https://zing.atelier.test' -H 'x-zing-ticket: garbage' https://lan.zing.atelier.test:18453/api/uploads | tr -d '\r')
COUNT=$(echo "$LANE_4XX" | grep -ci '^access-control-allow-origin:')
[ "$COUNT" = 1 ] || fail "lane 4xx ACAO count $COUNT"

echo "== preview port only serves preview names"
APPHOST=$(curl -sk --resolve zing.atelier.test:18025:127.0.0.1 -o /dev/null -w '%{http_code}' https://zing.atelier.test:18025/)
[ "$APPHOST" = 421 ] || fail "app host on preview port: $APPHOST"
PREVHOST=$(curl -sk --resolve page.atelier.test:18025:127.0.0.1 -o /dev/null -w '%{http_code}' "https://page.atelier.test:18025/p/$TASK/index.html")
case "$PREVHOST" in 200|302|401) ;; *) fail "preview host on preview port: $PREVHOST" ;; esac

echo "== real IP in the edge log"
req "${PUBLIC[@]}" -o /dev/null "$H/api/source"
docker logs a24-edge-test > "$WORK/edge.log" 2>&1 || true
grep -q '127.0.0.2' "$WORK/edge.log" || fail "real client IP missing from access log"
echo "ok (edge saw 127.0.0.2)"

echo "== sse"
code=$(req "${PUBLIC[@]}" -b "$JAR" -o /dev/null -w '%{http_code}' -m 3 -D "$WORK/sse.h" "$H/api/tasks/$TASK/events" || true)
[ "$code" = 200 ] && grep -qi 'text/event-stream' "$WORK/sse.h" || fail "sse"

echo "== websocket"
node -e '
const { WebSocket } = require(process.argv[1] + "/node_modules/ws")
const jar = require("node:fs").readFileSync(process.argv[3], "utf8")
const cookie = jar.split("\n").filter((l) => l.includes("atelier.session_token")).map((l) => { const c = l.replace(/^#HttpOnly_/, "").split("\t"); return c[5] + "=" + c[6] }).join("; ")
const sock = new WebSocket("wss://zing.atelier.test:17443/api/tasks/" + process.argv[2] + "/browser/screen", { headers: { cookie }, servername: "zing.atelier.test", rejectUnauthorized: false, lookup: (_h, o, cb) => (o && o.all) ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4) })
const timer = setTimeout(() => { console.error("ws timeout"); process.exit(1) }, 5000)
sock.on("open", () => { clearTimeout(timer); console.log("ok (101)"); process.exit(0) })
sock.on("error", (e) => { console.error("ws error", e.message); process.exit(1) })
' "$ROOT" "$TASK" "$JAR"

echo "== websocket from the preview origin"
node -e '
const { WebSocket } = require(process.argv[1] + "/node_modules/ws")
const jar = require("node:fs").readFileSync(process.argv[3], "utf8")
const cookie = jar.split("\n").filter((l) => l.includes("atelier.session_token")).map((l) => { const c = l.replace(/^#HttpOnly_/, "").split("\t"); return c[5] + "=" + c[6] }).join("; ")
const sock = new WebSocket("wss://zing.atelier.test:17443/api/tasks/" + process.argv[2] + "/browser/screen", { headers: { cookie, origin: "https://page.atelier.test" }, servername: "zing.atelier.test", rejectUnauthorized: false, lookup: (_h, o, cb) => (o && o.all) ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4) })
const timer = setTimeout(() => { console.error("ws timeout"); process.exit(1) }, 5000)
sock.on("open", () => setTimeout(() => { if (sock.readyState === 3) { clearTimeout(timer); console.log("ok (1008)"); process.exit(0) } console.error("still open"); process.exit(1) }, 1000))
sock.on("error", (e) => { console.error("ws error", e.message); process.exit(1) })
' "$ROOT" "$TASK" "$JAR"

echo "== websocket with a real ticket on the direct lane"
TICKET=$(curl -sk "${RES[@]}" "${PUBLIC[@]}" -b "$JAR" -H 'content-type: application/json' -d "{\"taskId\":\"$TASK\"}" "$H/api/direct/ticket" | sed -n 's/.*"ticket":"\([^"]*\)".*/\1/p')
[ -n "$TICKET" ] || fail "ticket mint"
node -e '
const { WebSocket } = require(process.argv[1] + "/node_modules/ws")
const sock = new WebSocket("wss://lan.zing.atelier.test:18453/api/tasks/" + process.argv[2] + "/browser/screen?ticket=" + encodeURIComponent(process.argv[3]), { headers: { origin: "https://zing.atelier.test" }, servername: "lan.zing.atelier.test", rejectUnauthorized: false, lookup: (_h, o, cb) => (o && o.all) ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4) })
let opened = false
const timer = setTimeout(() => { console.error("ws timeout"); process.exit(1) }, 5000)
sock.on("open", () => { opened = true })
sock.on("close", (code) => { clearTimeout(timer); if (!opened) { console.error("closed before open", code); process.exit(1) } if (code === 1008) { console.error("origin rejected"); process.exit(1) } console.log("ok (lane accepted, close " + code + ")"); process.exit(0) })
sock.on("error", (e) => { console.error("ws error", e.message); process.exit(1) })
' "$ROOT" "$TASK" "$TICKET"

echo "== upload and download"
head -c 1024 /dev/urandom > "$WORK/blob.bin"
UP=$(req "${PUBLIC[@]}" -b "$JAR" -F "files=@$WORK/blob.bin" "$H/api/uploads" | sed -n 's/.*"name":"\([^"]*\)".*/\1/p')
[ -n "$UP" ] || fail "upload"
mkdir -p "$ROOT/data/acme-webroot/__probe"
req "${PUBLIC[@]}" -o /dev/null "$H/metrics"

echo "== preview page"
req "${PUBLIC[@]}" -b "$JAR" -X PUT -H 'content-type: text/plain' \
  --data '<!doctype html><title>p</title><h1 id="x">preview</h1>' \
  "$H/api/tasks/$TASK/files/content?path=public/index.html" -o /dev/null
PREVIEW=$(curl -sk "${RES[@]}" "${PUBLIC[@]}" -b "$JAR" -H 'content-type: application/json' -d '{}' "$H/api/tasks/$TASK/preview" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
case "$PREVIEW" in https://page.atelier.test/*) echo "ok preview on page.atelier.test" ;; *) fail "preview url: $PREVIEW" ;; esac
req "${PUBLIC[@]}" -b "$JAR" -o /dev/null -w '' "${PREVIEW/https:\/\/page.atelier.test/https:\/\/page.atelier.test:17443}" 2>/dev/null || true
BODY=$(curl -skL "${RES[@]}" "${PUBLIC[@]}" -b "$JAR" -c "$WORK/pv.jar" "${PREVIEW/https:\/\/page.atelier.test/https:\/\/page.atelier.test:17443}")
echo "$BODY" | grep -q 'preview' || fail "preview body"

echo "ALL OK"
