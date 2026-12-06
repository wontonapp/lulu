#!/usr/bin/env bash
# Render an HTML file (or URL) to PDF with Chromium, Chinese-safe.
# Usage: run-print.sh [Path/to.html|URL] out.pdf
set -euo pipefail
case "${SANDBOX_RUNTIME:-runc}" in
  gvisor | runsc)
    export CHROMIUM_ARGS="--no-sandbox --single-process --disable-dev-shm-usage"
    ;;
esac
exec node /opt/sandbox/print.mjs "$@"
