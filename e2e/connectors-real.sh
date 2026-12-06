#!/usr/bin/env bash
# 真实平台冒烟：主人在开发栈填好凭据后一键跑。
# 用法：BASE=http://127.0.0.1:3020 bash e2e/connectors-real.sh
# 只跑环境变量齐了的平台；装完测试并打印工具数，最后断开（不删邮箱信）。
set -uo pipefail
BASE=${BASE:-http://127.0.0.1:3020}
KEY=${KEY:-$(cat "$(dirname "$0")/../secrets/api.key" 2>/dev/null)}
export https_proxy=${https_proxy:-}

say() { printf '\n== %s\n' "$*"; }
api() {
  local method=$1 path=$2 body=${3:-}
  curl -sS -X "$method" "$BASE$path" \
    ${KEY:+-H "x-api-key: $KEY"} -H 'content-type: application/json' \
    ${body:+-d "$body"}
}

check() { # name catalog-json
  local name=$1 payload=$2
  say "$name：预览"
  local preview
  preview=$(api POST /api/connectors/preview "$payload")
  if ! grep -q previewId <<<"$preview"; then echo "预览失败：$preview"; return 1; fi
  local id
  id=$(sed -n 's/.*"previewId":"\([^"]*\)".*/\1/p' <<<"$preview")
  echo "工具：$(grep -o '"name":"[^"]*"' <<<"$preview" | wc -l) 个"
  say "$name：安装"
  local installed
  installed=$(api POST /api/connectors "{\"previewId\":\"$id\"}")
  local cid
  cid=$(sed -n 's/.*"id":"\([^"]*\)".*/\1/p' <<<"$installed")
  if [ -z "$cid" ]; then echo "安装失败：$installed"; return 1; fi
  echo "测试：$(api POST "/api/connectors/$cid/test")"
  echo "断开：$(api DELETE "/api/connectors/$cid")"
}

status=0

if [ -n "${FEISHU_APP_ID:-}" ] && [ -n "${FEISHU_APP_SECRET:-}" ]; then
  check 飞书 "{\"catalogId\":\"feishu\",\"fields\":{\"app_id\":\"$FEISHU_APP_ID\",\"app_secret\":\"$FEISHU_APP_SECRET\"}}" || status=1
else
  echo '跳过飞书（缺 FEISHU_APP_ID / FEISHU_APP_SECRET）'
fi

if [ -n "${DINGTALK_CLIENT_ID:-}" ] && [ -n "${DINGTALK_CLIENT_SECRET:-}" ]; then
  check 钉钉 "{\"catalogId\":\"dingtalk\",\"fields\":{\"client_id\":\"$DINGTALK_CLIENT_ID\",\"client_secret\":\"$DINGTALK_CLIENT_SECRET\"}}" || status=1
else
  echo '跳过钉钉（缺 DINGTALK_CLIENT_ID / DINGTALK_CLIENT_SECRET）'
fi

if [ -n "${WECOM_BOT_ID:-}" ] && [ -n "${WECOM_BOT_SECRET:-}" ]; then
  check 企业微信 "{\"catalogId\":\"wecom\",\"fields\":{\"bot_id\":\"$WECOM_BOT_ID\",\"bot_secret\":\"$WECOM_BOT_SECRET\"}}" || status=1
else
  echo '跳过企业微信（缺 WECOM_BOT_ID / WECOM_BOT_SECRET）'
fi

if [ -n "${BAIDU_NETDISK_TOKEN:-}" ]; then
  check 百度网盘 "{\"catalogId\":\"baidu-netdisk\",\"fields\":{\"token\":\"$BAIDU_NETDISK_TOKEN\"}}" || status=1
else
  echo '跳过百度网盘（缺 BAIDU_NETDISK_TOKEN）'
fi

if [ -n "${MAIL_EMAIL:-}" ] && [ -n "${MAIL_AUTH_CODE:-}" ] && [ -n "${MAIL_IMAP_HOST:-}" ] && [ -n "${MAIL_SMTP_HOST:-}" ]; then
  check 邮箱 "{\"catalogId\":\"email\",\"fields\":{\"email\":\"$MAIL_EMAIL\",\"username\":\"${MAIL_USERNAME:-$MAIL_EMAIL}\",\"authCode\":\"$MAIL_AUTH_CODE\",\"imapHost\":\"$MAIL_IMAP_HOST\",\"imapPort\":\"${MAIL_IMAP_PORT:-993}\",\"smtpHost\":\"$MAIL_SMTP_HOST\",\"smtpPort\":\"${MAIL_SMTP_PORT:-465}\",\"secure\":\"${MAIL_SECURE:-1}\"}}" || status=1
else
  echo '跳过邮箱（缺 MAIL_EMAIL / MAIL_AUTH_CODE / MAIL_IMAP_HOST / MAIL_SMTP_HOST）'
fi

exit "$status"
