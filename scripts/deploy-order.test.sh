#!/bin/bash
# up.sh must not cut live work: wait for busy, drain the API, then rebuild
# containers, restart sandboxd, sync accounts, and only then start the API.
set -uo pipefail
cd "$(dirname "$0")/.."
fail=0

line() { if [ "${2:-first}" = last ]; then grep -n "$1" scripts/up.sh | tail -1 | cut -d: -f1; else grep -n "$1" scripts/up.sh | head -1 | cut -d: -f1; fi; }
before() {
  local what=$1 earlier=$2 later=$3 mode=${4:-first}
  local a b
  a=$(line "$earlier")
  b=$(line "$later" "$mode")
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then echo "ok   $what"; else echo "FAIL $what ($earlier=$a $later=$b)"; fail=1; fi
}

before "busy gate runs before draining" 'busy-check.sh' 'drain-api.sh'
before "API load check runs before draining" 'if ! api_load_check' 'drain-api.sh'
before "drain runs before containers are replaced" 'drain-api.sh' 'container_once demo-atelier-searxng'
before "edge ports are checked before draining" 'edge-ports.sh' 'drain-api.sh'
before "drain runs before the edge is replaced" 'drain-api.sh' 'container_once demo-atelier-edge'
before "sandboxd is up before the API" 'restart demo-atelier-sandboxd' 'systemctl --user start demo-atelier-api' last
before "accounts are synced before the API starts" 'sync-accounts.mjs' 'systemctl --user start demo-atelier-api' last
before "the API starts before the health gate" 'systemctl --user start demo-atelier-api' 'API did not become healthy' last
before "seed runs after the API is healthy" 'API did not become healthy' 'seed.mjs'

if [ "$(grep -c -- '--log-opt max-size=20m' scripts/up.sh)" = 4 ]; then echo "ok   all four containers cap their logs"; else echo "FAIL container log caps"; fail=1; fi
if grep -q 'serving the previous dist' scripts/up.sh; then echo "FAIL web build can fall back to the old dist"; fail=1; else echo "ok   web build failure is fatal"; fi
if grep -q 'H3_OLD.*H3_UNIT' scripts/up.sh; then echo "ok   h3 tunnel restarts only when needed"; else echo "FAIL h3 tunnel restart is unconditional"; fail=1; fi

bash scripts/magpie-deploy.test.sh || fail=1

[ "$fail" = 0 ] && echo PASS
exit "$fail"
