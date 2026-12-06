#!/usr/bin/env bash
# 真实服务商冒烟：主人填 OPENAI_BASE / OPENAI_KEY / OPENAI_MODEL 后跑。
# 用法：BASE=http://127.0.0.1:3020 OPENAI_BASE=https://api.example.com/v1 OPENAI_KEY=… bash e2e/models-real.sh
set -uo pipefail
BASE=${BASE:-http://127.0.0.1:3020}
KEY=${KEY:-$(cat "$(dirname "$0")/../secrets/api.key" 2>/dev/null)}
: "${OPENAI_BASE:?要 OPENAI_BASE}"
: "${OPENAI_KEY:?要 OPENAI_KEY}"
: "${OPENAI_MODEL:?要 OPENAI_MODEL}"

api() {
  local method=$1 path=$2 body=${3:-}
  curl -sS -X "$method" "$BASE$path" ${KEY:+-H "x-api-key: $KEY"} -H 'content-type: application/json' ${body:+-d "$body"}
}

echo '== 加服务商并列模型（本地是公网 https；Ollama 先让管理员放行网段）'
add=$(api POST /api/models/providers "{\"name\":\"真实冒烟\",\"baseUrl\":\"$OPENAI_BASE\",\"key\":\"$OPENAI_KEY\"}")
echo "$add" | head -c 500; echo
id=$(sed -n 's/.*"provider":{"id":"\([^"]*\)".*/\1/p' <<<"$add")
[ -n "$id" ] || { echo '没加上'; exit 1; }

echo '== 选模型'
echo "$(api PUT /api/models/choice "{\"providerId\":\"$id\",\"model\":\"$OPENAI_MODEL\"}")"

echo '== 建一轮对话（看事件里 modelSource=own 和回答）'
task=$(api POST /api/tasks '{"prompt":"用一句话回答：你是哪个模型？"}')
echo "$task" | head -c 300; echo
tid=$(sed -n 's/.*"id":"\([^"]*\)".*/\1/p' <<<"$task")
for _ in $(seq 1 40); do
  status=$(api GET "/api/tasks/$tid" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')
  case "$status" in running|queued) sleep 3 ;; *) break ;; esac
done
api GET "/api/tasks/$tid" | head -c 1_500; echo
api GET "/api/tasks/$tid/events/history?after=0&limit=50" | grep -o '"modelSource":"[a-z]*"' | head -1

echo '== 回平台并删服务商'
api DELETE /api/models/choice >/dev/null
api DELETE "/api/models/providers/$id" >/dev/null
echo done
