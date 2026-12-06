#!/usr/bin/env bash
# Image acceptance test. Runs the shipped image under every runtime the Docker
# daemon exposes (always runc, plus runsc and Kata when installed) and checks:
# exec, shell, Python + venv, the preview server's traversal rules, and a real
# Playwright screenshot with the launcher's per-runtime flags.
#
#   sandbox/test-image.sh                    # build, then test
#   BUILD=0 IMAGE=cellar-sandbox:test RUNTIMES=runc sandbox/test-image.sh
set -euo pipefail

cd "$(dirname "$0")/.."
IMAGE=${IMAGE:-cellar-sandbox:test}
MAX_BYTES=${MAX_BYTES:-2500000000}
BUILD=${BUILD:-1}

if [ "${BUILD}" = 1 ]; then
  docker build -f sandbox/Dockerfile -t "${IMAGE}" .
fi

available=$(docker info --format '{{range $k, $v := .Runtimes}}{{$k}}{{"\n"}}{{end}}')
if [ -n "${RUNTIMES:-}" ]; then
  runtimes=${RUNTIMES}
else
  runtimes=runc
  grep -qx runsc <<<"${available}" && runtimes="${runtimes} runsc"
  grep -qx kata-runtime <<<"${available}" && runtimes="${runtimes} kata-runtime"
fi

common=(--rm --read-only
  --tmpfs /workspace:rw,mode=1777,size=256m
  --tmpfs /tmp:rw,mode=1777,size=128m
  --cap-drop ALL --security-opt no-new-privileges
  --security-opt seccomp=sandbox/seccomp.json
  --pids-limit 512 --memory 1g --cpus 1)

# Runtime flag only when the daemon actually has it.
rt_flags() {
  if grep -qx "$1" <<<"${available}"; then printf '%s\n' --runtime "$1"; fi
}

run() {
  local rt=$1; shift
  mapfile -t flags < <(rt_flags "${rt}")
  docker run "${flags[@]}" "${common[@]}" "$@"
}

fail() { echo "FAIL [$1] $2" >&2; exit 1; }

size=$(docker image inspect -f '{{.Size}}' "${IMAGE}")
echo "image ${IMAGE}: $((size / 1000000)) MB (limit $((MAX_BYTES / 1000000)) MB)"
[ "${size}" -lt "${MAX_BYTES}" ] || fail size "image exceeds ${MAX_BYTES} bytes"

run runc "${IMAGE}" true || fail runc "true"
run runc "${IMAGE}" sh -c 'id -u | grep -qx 10001 && echo shell-ok' || fail runc shell
run runc "${IMAGE}" python3 -c 'import json, sys; print(sys.version.split()[0])' || fail runc python
run runc "${IMAGE}" sh -c 'python3 -m venv /tmp/venv && /tmp/venv/bin/python -c "import sys; assert sys.prefix == \"/tmp/venv\"; print(sys.prefix)"' || {
  echo "--- venv diagnostics" >&2
  run runc "${IMAGE}" sh -c 'python3 -m venv --without-pip /tmp/venv2 && echo without-pip-ok; /tmp/venv2/bin/python -m ensurepip --upgrade --default-pip 2>&1 | tail -25' || true
  fail runc venv
}
run runc "${IMAGE}" sh -c 'command -v git rg curl jq node python3 >/dev/null && echo tools-ok' || fail runc tools

for rt in ${runtimes}; do
  case "${rt}" in
    runsc) mode=gvisor ;;
    kata-runtime) mode=kata ;;
    *) mode=runc ;;
  esac

  run "${rt}" -e SANDBOX_RUNTIME="${mode}" "${IMAGE}" \
    /opt/sandbox/run-browser.sh --flags-only >/tmp/flags.$$
  args=$(cat /tmp/flags.$$)
  rm -f /tmp/flags.$$
  if [ "${mode}" = gvisor ]; then
    for flag in --no-sandbox --single-process --disable-dev-shm-usage; do
      grep -q -- "${flag}" <<<"${args}" || fail "${rt}" "missing ${flag} in '${args}'"
    done
  else
    [ -z "${args}" ] || fail "${rt}" "expected normal flags, got '${args}'"
  fi

  run "${rt}" -e SANDBOX_RUNTIME="${mode}" "${IMAGE}" \
    sh -c 'mkdir -p /workspace/public && /opt/sandbox/run-browser.sh "data:text/html,<h1>cellar</h1>" /workspace/public/shot.png && head -c4 /workspace/public/shot.png | od -An -tx1 | grep -q "89 50 4e 47"' \
    || fail "${rt}" "playwright screenshot"
  echo "PASS [${rt}] flags='${args}' screenshot"
done

# Preview server: one shell drives agentd, then probes it from inside.
run runc "${IMAGE}" sh -c '
  set -eu
  mkdir -p /workspace/public/sub
  printf "<h1>root</h1>" > /workspace/public/index.html
  printf "<h1>sub</h1>" > /workspace/public/sub/index.html
  printf "console.log(1)" > /workspace/public/sub/app.js
  printf "<p>secret</p>" > /workspace/secret.html
  ln -s /etc /workspace/public/etc-link
  node /opt/agentd/index.mjs > /tmp/agentd.log 2>&1 &
  pid=$!
  trap "kill $pid" EXIT
  for _ in $(seq 1 50); do curl -fsS http://127.0.0.1:8788/healthz >/dev/null 2>&1 && break; sleep 0.1; done

  body=$(curl -fsS http://127.0.0.1:8080/)
  printf "%s" "$body" | grep -q root || { echo "root index missing" >&2; exit 1; }
  curl -fsS http://127.0.0.1:8080/sub/ | grep -q sub
  curl -fsS http://127.0.0.1:8080/sub/app.js | grep -q console.log
  curl -fsSI http://127.0.0.1:8080/ | grep -qi "cache-control: no-store"
  curl -fsSI http://127.0.0.1:8080/sub/app.js | grep -qi "content-type: text/javascript"

  status() { curl -s -o /dev/null -w "%{http_code}" --path-as-is "$1"; }
  [ "$(status http://127.0.0.1:8080/../etc/passwd)" = 404 ] || { echo "dotdot leak" >&2; exit 1; }
  [ "$(status http://127.0.0.1:8080/%2e%2e/%2e%2e/etc/passwd)" = 404 ] || { echo "encoded dotdot leak" >&2; exit 1; }
  [ "$(status http://127.0.0.1:8080/etc-link/hostname)" = 404 ] || { echo "symlink escape" >&2; exit 1; }
  [ "$(status http://127.0.0.1:8080/missing)" = 404 ]
  [ "$(status "http://127.0.0.1:8080/%00")" = 400 ]
  [ "$(curl -s -o /dev/null -w "%{http_code}" -X POST http://127.0.0.1:8080/)" = 405 ]
  [ "$(curl -s -o /dev/null -w "%{http_code}" -I http://127.0.0.1:8080/sub/)" = 200 ]
  echo "preview server ok"
' || fail runc preview
echo "PASS [runc] preview server"

echo "all runtimes passed: ${runtimes}"
