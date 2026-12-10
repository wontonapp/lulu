#!/bin/bash
# PUBLIC_ENABLED is per-machine configuration in deploy/local.env; a value in
# the environment overrides it for one run. Default is local-only.

read_public_enabled() {
  [ -f "${1:-}" ] || return 0
  sed -n 's/^PUBLIC_ENABLED=//p' "$1" | tail -1 | sed 's/^[[:space:]]*//; s/[[:space:]]*$//'
}

resolve_public_enabled() {
  local file_value=${1:-} env_value=${2:-} value
  value=${env_value:-${file_value:-0}}
  value=$(printf '%s' "$value" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
  case "$value" in
    \"*\") value=${value:1:${#value}-2} ;;
    \'*\') value=${value:1:${#value}-2} ;;
  esac
  case "$value" in
    0 | 1) printf '%s\n' "$value" ;;
    *) echo "PUBLIC_ENABLED 只能是 0 或 1（现在：$value）" >&2; return 1 ;;
  esac
}
