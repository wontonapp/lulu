#!/bin/bash
# Loads deploy/local.env for a standalone script. The caller may set ROOT
# first; otherwise the checkout is found from this file. ATELIER_LOCAL_ENV
# picks another file (tests use deploy/local.env.example).
# shellcheck shell=bash
ROOT=${ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
ATELIER_LOCAL_ENV=${ATELIER_LOCAL_ENV:-$ROOT/deploy/local.env}
if [ ! -f "$ATELIER_LOCAL_ENV" ]; then
  echo "缺部署本地配置 $ATELIER_LOCAL_ENV" >&2
  echo "从 deploy/local.env.example 复制一份，按里面的说明填好" >&2
  exit 1
fi
# shellcheck disable=SC1090
. "$ATELIER_LOCAL_ENV"
need_env() {
  local key
  for key in "$@"; do
    [ -n "${!key:-}" ] || { echo "deploy/local.env 缺 $key" >&2; exit 1; }
  done
}
expand_home() { local value=$1; printf '%s' "${value/#\~/$HOME}"; }
