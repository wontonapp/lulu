#!/bin/bash
# Idempotent local secrets. Everything lives under secrets/ (0600, gitignored).
set -euo pipefail
cd "$(dirname "$0")/.."

umask 077
mkdir -p secrets data/run data/logs data/artifacts

new() { openssl rand -base64 32 | tr -dc 'A-Za-z0-9' | head -c "$1"; }

[ -s secrets/session.key ] || new 48 > secrets/session.key
[ -s secrets/preview.key ] || new 48 > secrets/preview.key
[ -s secrets/api.key ] || new 40 > secrets/api.key
[ -s secrets/exec.key ] || new 40 > secrets/exec.key
[ -s secrets/sandboxd.key ] || new 40 > secrets/sandboxd.key
[ -s secrets/searxng.secret ] || new 48 > secrets/searxng.secret
[ -s secrets/admin-password ] || new 20 > secrets/admin-password
# AES-256-GCM key for connector tokens; kept as its base64 form.
[ -s secrets/connectors.key ] || openssl rand -base64 32 > secrets/connectors.key
[ -s secrets/demo-user-1 ] || new 16 > secrets/demo-user-1
[ -s secrets/demo-user-2 ] || new 16 > secrets/demo-user-2
[ -s secrets/demo-zhang ] || new 16 > secrets/demo-zhang
# `secrets/secrets` is a self-symlink; a bare glob would chmod the directory
# through it and lose its search bit mid-command.
chmod 700 secrets
for file in secrets/*; do
  [ -f "$file" ] && chmod 600 "$file"
done

accounts=secrets/accounts.txt
if [ ! -s "$accounts" ]; then
  cat > "$accounts" <<EOF
# Atelier demo accounts（随机生成，别提交）
# username	displayName	password	role
EOF
fi

# Only add missing seed rows: hand-added test accounts and their passwords stay.
ensure_account() {
  local username=$1 display=$2 file=$3 role=$4
  if awk -F'\t' -v u="$username" '$1 == u { found = 1 } END { exit !found }' "$accounts"; then return; fi
  printf '%s\t%s\t%s\t%s\n' "$username" "$display" "$(cat "secrets/$file")" "$role" >> "$accounts"
}

ensure_account admin 管理员 admin-password admin
ensure_account demo-li 示例·李 demo-user-1 member
ensure_account demo-wang 示例·王 demo-user-2 member
ensure_account demo-zhang 演示-张（示例） demo-zhang member
chmod 600 "$accounts"
