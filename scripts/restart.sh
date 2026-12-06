#!/bin/bash
# Restart one or more demo units (api, preview, sandboxd) without rebuilding.
set -euo pipefail
cd "$(dirname "$0")/.."
for name in "$@"; do
  systemctl --user restart "demo-atelier-$name"
  echo "restarted $name"
done
