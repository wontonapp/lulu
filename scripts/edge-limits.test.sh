#!/bin/bash
# SSE connection limits key on the login cookie, not the address: every external
# client arrives through one frp address. Three sessions must each keep eight
# streams open at the same time.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
stub=; nginx=
cleanup() { [ -n "$nginx" ] && docker rm -f "$nginx" >/dev/null 2>&1; [ -n "$stub" ] && kill "$stub" 2>/dev/null; rm -rf "$tmp"; }
trap cleanup EXIT

port=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
upstream=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
node -e '
const http=require("http"); const port=+process.argv[1];
http.createServer((req,res)=>{ res.writeHead(200,{"content-type":"text/event-stream"}); res.write("retry: 2000\n\n"); const t=setInterval(()=>res.write(": keepalive\n\n"),200); req.on("close",()=>clearInterval(t)) }).listen(port,"127.0.0.1")
' "$upstream" & stub=$!

# Take the real map + zone lines, so this test follows the production key.
sed -n '/# Everyone outside/,/limit_req_zone/p' "$ROOT/deploy/edge/nginx.conf" >"$tmp/limits.conf"
conn=$(grep -m1 'limit_conn zing_sse' "$ROOT/deploy/edge/sse.conf" | sed 's/^ *//;s/ *$//')
req=$(grep -m1 'limit_req zone=zing_files' "$ROOT/deploy/edge/sse.conf" | sed 's/^ *//;s/ *$//')
cat >"$tmp/nginx.conf" <<CONF
worker_processes 1;
error_log /dev/stderr warn;
pid /tmp/nginx.pid;
events { worker_connections 256; }
http {
  access_log off;
  $(cat "$tmp/limits.conf")
  server {
    listen 127.0.0.1:$port;
    location = /api/events {
      $req
      $conn
      proxy_pass http://127.0.0.1:$upstream;
      proxy_buffering off;
      proxy_read_timeout 1h;
    }
  }
}
CONF

nginx=$(docker run -d --name "edge-limits-$port" --network host -v "$tmp/nginx.conf:/etc/nginx/nginx.conf:ro" nginx:1.30.2-alpine)
for _ in $(seq 1 50); do code=$(curl -s --max-time 0.3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/api/events" || true); [ "$code" = 200 ] && break; sleep 0.1; done

result=$(node - "$port" <<'NODE'
const http=require('http')
const port=+process.argv[2]
const burst=(session,n)=>Promise.all(Array.from({length:n},()=>new Promise((resolve)=>{
  const req=http.request({host:'127.0.0.1',port,path:'/api/events',headers:{cookie:`__Host-atelier.session_token=${session}`},agent:false},(res)=>{
    resolve(res.statusCode); setTimeout(()=>req.destroy(),3000)
  }); req.on('error',()=>resolve(0)); req.end()
})))
;(async()=>{
  const sessions=await Promise.all(['a','b','c'].map((s)=>burst(s,8)))
  const overflow=await burst('a',25)
  const first=sessions.flat()
  console.log(JSON.stringify({bad:first.filter((s)=>s!==200).length, capped:overflow.filter((s)=>s===503).length}))
})()
NODE
)
bad=$(node -e 'console.log(JSON.parse(process.argv[1]).bad)' "$result")
capped=$(node -e 'console.log(JSON.parse(process.argv[1]).capped)' "$result")
if [ "$bad" != 0 ] || [ "$capped" -lt 1 ]; then docker logs "$nginx" 2>&1 | tail -20; fi
echo "three sessions x 8 streams, non-200: $bad; overflow rejected: $capped"
[ "$bad" = 0 ] && [ "$capped" -ge 1 ]
