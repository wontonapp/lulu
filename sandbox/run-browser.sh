#!/usr/bin/env bash
# Chromium launcher that adapts flags to the container runtime.
#
#   gVisor (runsc): no kernel-level Chromium sandbox is usable, and gVisor's
#   syscall emulation makes the multi-process zygote fragile -> --no-sandbox,
#   --single-process, --disable-dev-shm-usage (shm is limited in-sandbox).
#   Kata: real kernel in a micro-VM -> normal flags, Chromium sandbox left on.
#   runc: normal flags too; the seccomp profile and non-root user carry the load.
#
# Usage: run-browser.sh [url|path] [out.png]
set -euo pipefail

case "${SANDBOX_RUNTIME:-runc}" in
  gvisor | runsc)
    export CHROMIUM_ARGS="--no-sandbox --single-process --disable-dev-shm-usage"
    ;;
  kata | runc | "")
    export CHROMIUM_ARGS="${CHROMIUM_ARGS:-}"
    ;;
  *)
    echo "run-browser: unknown SANDBOX_RUNTIME '${SANDBOX_RUNTIME}' (want runc, gvisor or kata)" >&2
    exit 64
    ;;
esac

if [ "${1:-}" = "--flags-only" ]; then
  printf '%s\n' "${CHROMIUM_ARGS}"
  exit 0
fi

exec node /opt/sandbox/screenshot.mjs "$@"
