#!/bin/bash
# Headless Chromium that the CDP relay and Playwright connect to. Kata runs a
# real kernel, but chrome-headless-shell still needs --no-sandbox for its namespaces.
set -euo pipefail
CHROME=$(find /opt/pw -name chrome-headless-shell -type f | head -1)
mkdir -p /tmp/chrome
exec "$CHROME" \
  --headless=new \
  --no-sandbox \
  --disable-dev-shm-usage \
  --disable-gpu \
  --remote-debugging-address=0.0.0.0 \
  --remote-debugging-port=9222 \
  --remote-allow-origins=* \
  --user-data-dir=/tmp/chrome \
  --window-size=1280,800 \
  about:blank
