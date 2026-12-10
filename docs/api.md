# Atelier API v1

契约唯一来源。前端、A2、A3 都按这份做；改动先改这里再改 `packages/shared`，两边同一个提交。

- 所有请求/响应 `application/json; charset=utf-8`，除了文件下载和 SSE。
- 会话用 Better Auth 的签名 HttpOnly cookie `atelier.session_token`（`Path=/; SameSite=Lax; HttpOnly`，30 天，用了就续期），不放在 URL。
- 运维脚本仍可用 `X-API-Key` 或 `Authorization: Bearer`，视为 `admin`。
- 时间一律 ISO-8601 UTC 字符串；ID 是 UUID。
- 任务、消息、事件都按用户隔离：别人的任务资源返回 404。
- 管理员接口要求角色 `admin`。

## 错误

失败一律：

```json
{ "error": { "code": "invalid_input", "message": "prompt is required" } }
```

| code | HTTP | 含义 |
|---|---|---|
| `unauthorized` | 401 | 未登录 / 会话过期 |
| `forbidden` | 403 | 角色或归属不对 |
| `invalid_input` | 400/413 | 参数或体积不合法 |
| `not_found` | 404 | 资源不存在或不属于你 |
| `conflict` | 409 | 状态冲突（任务已结束、分享已存在） |
| `unknown_audience` | 400 | 应用令牌的 `aud` 没登记 |
| `app_token_login_required` | 401 | 签应用令牌要有浏览器会话 |
| `quota_exceeded` | 429 | 并发任务 / 存储配额超了 |
| `model_unavailable` | 502 | 模型连不上或超时 |
| `sandbox_unavailable` | 502 | 执行层不可用 |
| `upstream_unavailable` | 502 | SearXNG / 网页等上游不可用 |
| `tool_failed` | 422 | 工具本身报错 |
| `tool_timeout` | 504 | 单个工具超时，可继续 |
| `upstream_timeout` | 504 | 模型/上游流超时，任务进入 interrupted |
| `already_claimed` | 409 | 这次活动已经领过 |
| `starter_taken` | 409 | 新手猫已经选过 |
| `not_eligible` | 409 | 活动条件没满足 |
| `activity_ended` | 409 | 活动结束或还没开始 |
| `ended` | 409 | 共建已经结束，不能再认领或投票 |
| `already_voted` | 409 | 这次投票已经投过（一人一票，不能改） |
| `claim_taken` | 409 | 这个共建里你已经有一张卡 |
| `card_taken` | 409 | 这张普通卡已经有人在做 |
| `claim_cap` | 409 | 手上的卡到上限了 |
| `contest_full` | 409 | 比稿卡满了 |
| `trial_not_claimable` | 409 | 试玩卡不用认领 |
| `daily_cap` | 429 | 当天提卡或提交到上限 |
| `outside_scope` | 403 | 改动不在卡的允许目录 |
| `protected` | 403 | 改了只读的测试、配置或项目卡 |
| `needs_dep` | 403 | 动了依赖，要单独开卡 |
| `too_many_lines` | 400 | 改动行数超上限 |
| `too_many_files` | 400 | 改动文件数超上限 |
| `too_long` | 400 | 字段超长 |
| `card_limit` | 409 | 这个共建的卡到上限了 |
| `attempts` | 429 | 这张卡的提交次数用完 |
| `symlink` | 403 | 提交里有符号链接 |
| `insufficient_vouchers` | 409 | 没有铸造券 |
| `insufficient_credits` | 409 | 额度不够 |
| `sold_out` | 409 | 份数卖完 |
| `price_changed` | 409 | 买的时候总价变了，`price` 字段给新价 |
| `not_operator` | 403 | 不是这件作品的经营者 |
| `not_owner` | 403 | 不是宠物/药水/悬赏的归属人 |
| `frozen` | 409 | 作品、宠物或变身被冻结 |
| `not_listed` | 409 | 作品没在卖 |
| `limit_reached` | 429 | 当天开单到上限 |
| `generator_not_connected` | 503 | 没配置任何视频后端 |
| `image_backend_not_connected` | 503 | 要生图（新角色或换外观），生图还没接 |
| `backend_unavailable` | 502 | 开单/开版时所有同类机器都连不上，`message` 带每台的原因和最后在线时间；或作业换了后端重试仍送不出去 |
| `generator_failed` | 502 | 后端报错、超时或成品审核两次没过 |
| `internal` | 500 | 其余 |

SSE 里的错误用 `log` 或 `task.failed` 事件带同一个 `code`。前端按 code 显示人话。

## 认证与账号

打开页面要登录：没有会话时前端带去 `/login`。注册完全开放，外网也能注册，不要注册码，也不用管理员批准；陌生人注册后靠后台停用处理。只用用户名和密码，不需要邮箱或手机号。

| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/api/auth/register` | `{username, password, displayName?}` → `{user}`，任何来源都能注册；用户名不区分大小写，3–40 位小写字母、数字、`.`、`_`、`-` |
| `POST` | `/api/auth/login` | `{username, password}` → `{user}`，下发 cookie；公网按账号 5 次/窗口、内网 10 次，办公室共用的出口 IP 不按 IP 封 |
| `POST` | `/api/auth/forgot` | `{username}` → `{hint}`，演示环境没有邮件，提示去找管理员在后台生成一次性链接（1 小时有效，查不到用户也返回同样的提示） |
| `GET` | `/api/auth/forgot/:token` | 有效时返回 `{username}` |
| `POST` | `/api/auth/forgot/:token` | `{password}`；改密并登出所有会话，链接只能用一次 |
| `POST` | `/api/auth/logout` | 清 cookie |
| `GET` | `/api/auth/me` | 当前用户 `{user}`。带 `?optional=1` 时没会话也返回 200 `{user: null}` |
| `POST` | `/api/auth/app-token` | `{audience, theme, locale}` → `{token, expiresAt, audience}`；只给已登录的浏览器会话签 10 分钟 Ed25519 令牌，见 [app-token.md](app-token.md) |
| `GET` | `/api/apps` | 官方应用列表 `{apps: [{id, name, icon, url}]}`；登记随插件安装而来，现在恒为空 |
| `GET` | `/api/admin/users` | 用户列表 + 配额 + 用量 |
| `PATCH` | `/api/admin/users/:id` | 改 `role`、`disabled`、`quota`；停用立刻踢掉会话并暂停定时任务，恢复时重新排上 |
| `POST` | `/api/admin/users/:id/password` | `{password}` 重置 |

`/api/auth/*` 其余路径是 Better Auth 自带端点（`sign-up/email`、`sign-in/username`、`get-session` 等）。

`GET /.well-known/jwks.json` 公开应用令牌的验签公钥，不需要会话。旁枝应用的接入说明见 [app-token.md](app-token.md)。

`PATCH /api/auth/me` 的 `notifyWebhook` 只收 http(s)。保存时和每次发送前都会解析域名：任一解析结果是回环、私有、链路本地、组播或保留地址就返回 `400 invalid_input`（“这个地址在内网，出于安全不能用作通知地址”）。管理员可用 `WEBHOOK_ALLOWED_NETS` 放行 CIDR；这和 `web_fetch` 的 `FETCH_ALLOWED_NETS` 是两张独立的表。发送固定用解析出的地址、5 秒超时、不跟随重定向，响应体不回显。

`user = {id, username, displayName, role: "admin"|"member", disabled, quota, createdAt}`。
`quota = {maxConcurrentTasks, maxStorageBytes, maxCpu, maxMemoryMb}`；缺省取管理员配置（默认并发 10、存储 20 GB）。

## 个人偏好与记忆

偏好和记忆只属于本人。偏好（称呼、职业、回复偏好）进背景层，记忆进当前用户消息的动态块，项目要求排最后；冲突时项目要求优先。空的不拼。

记忆只用于**本人独享、主人在场**的对话：`main`/`side` 且不属于项目、且这一轮是主人发的；任务卡只读、可 `remember`。群聊、好友私聊、项目任务、cobuild 都不读不写：群/DM 的 `remember` 被访客工具表挡住，调用返回“只有主人自己能让我记东西”。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/profile` | `{profile}`；`profile = {name, occupation, reply, memoryEnabled, voiceGlossary, …}` |
| `PATCH` | `/api/profile` | 改 `name`（40 字）、`occupation`（80 字）、`reply`（1000 字）、`memoryEnabled`、`voiceGlossary`（2000 字） |
| `GET` | `/api/memories?scope=about_me\|agent` | 必带 `scope`；还可带 `q`、`before`（上一页 `next` 原样）、`limit`（默认 50，最多 100）。返回 `{enabled, memories:[{id,text,scope,origin,createdAt,source}], next, total}`，按 `(updatedAt,id)` 倒序 |
| `PATCH` | `/api/memories/:id` | `{text}`，最多 300 字；改成 `user_said`、清掉过期 |
| `DELETE` | `/api/memories/:id` | 删除一条 |
| `DELETE` | `/api/memories?scope=about_me\|agent` | 按 scope 清空；不带 scope 清空全部 |
| `PATCH` | `/api/tasks/:id` | `{memoryOff}` 开关这个对话不记；只有对话主人能改 |

`source` 是 `{taskKind,taskId,taskTitle,groupId,openable,messageId,snippet}` 或 `null`；群来源的 `groupId` 是 `groups.id`，源失效时 `openable=false`，页面按纯文字显示。

写：`remember` 工具把同一 scope 里归一化后相同的一句原地更新，最多 300 字；每人保留 5000 条，超出按最近更新删最旧，过期 7 天后删除。注入上限是常驻 12 条 / 700 字 + 相关 5 条 / 500 字，和库存量无关。删除、清空、手改都会摘掉历史动态块里的该条并让受影响摘要失效；自动更新不改变历史字节。

`memoryEnabled=false` 时全局不读不写。当前没有自动提取，只有用户明确说“记住/以后都”时才写。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/export` | 流式 zip：自己的全部任务，每任务 `task.md`（原话+对话）、`attachments/`、`deliverables/`；项目里别人的任务不导出 |

## 上下文预算

- 每个模型记 `context_window` 和 `max_output`（`model_limits`，按用户/服务商/模型；默认 32768 / 4096）。`/models` 返回的 `context_length` 只作初值；用户可在模型选择框里改，`PUT /api/models/limits` 保存。
- 每次请求按字符估算再按该模型上次实际输入 token 校准；触发线 `min(70%·窗口, 100K)`，压到 `min(50%·窗口, 60K)`，硬上限是 `窗口 - 最大输出 - 1024`。
- 摘要表 `conversation_summaries` 记覆盖的消息序号、数据版本和失效位；删记忆会递增 `user_data_versions` 并让摘要失效，生成中的压缩比对版本，对不上丢弃。
- 折叠分批做：攒够 12 条新结果、且未折叠内容超过 40000 字符才折一次，避免每步都改前缀、把上游的提示缓存全打掉。最近 8 条消息原样留着。折叠时旧调用参数缩成 160 字的备注，本轮做过什么另写一条进度检查点。
- 旧图片异步写 40 字描述到 `message_image_descriptions`。
- 提示缓存靠前缀逐字节相同：群聊、好友私聊的边界值按会话固定（服务端密钥派生，参与者算不出），正文和名字里的边界标签会转义；提问按发出的样子（时间、发言人、@ 码）原样成为下一轮历史。群聊私聊的动态块（时间、提示）按噜噜各存一份；主对话的“当前渠道”跟在本轮消息里，首轮、渠道变化或压缩覆盖旧行时写一次。私聊历史仍是 30 条滑动窗口，超过后每轮掉最老一条、前缀从第一条断，追加式历史留给后续分支。改这几处要量前后缀。
- 点数：`pointsOf(usage)`（`apps/api/src/quota.ts`）是唯一的换算口，输入里的缓存命中按 `CACHED_INPUT_WEIGHT = 0.1` 计（上游 `prompt_tokens` 已含缓存部分，不能再加一遍）。`model_usage` 原样存上游数字。
- 压缩和对话都记用量：`model_usage(user_id, scope, purpose, source, input_tokens, cached_input_tokens, output_tokens, task_id, created_at)`。`scope` 现在写 `self`，A41b/A41c 再填 `friend:<id>`/`group:<id>`。
- 查询函数：`UsageLedger.sum(userId, scope, since, until?, purpose?)`（`apps/api/src/usage.ts`），接口 `GET /api/usage`。
- 压不动时轮次失败类别 `context_overflow`，旧摘要和原话都保留。

## Agent

一个用户只有一个 Agent；宠物只是形象。`activePetId` 必须是自己养着的宠物，`null` 表示只显示默认头像。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/agent` | `{agent:{mainChatId,name,persona,activePetId,pet,state,tool,reaction,unread}, chats, tasks}`；首次调用会建 Agent 和主对话。`chats`、`tasks` 每行是 `[id, kind, title, status, updatedAt, unread, errorCategory, pinned]`，置顶的在前，其余新的在前；归档的 `side` 行不在 `chats` 里，也不计入 `chatCount` |
| `PATCH` | `/api/agent` | `{name?, persona?, activePetId?}`；名字 1-40 字，persona 最多 600 字 |
| `DELETE` | `/api/agent` | 删掉 Agent 和所有对话、笔记后重建一个；宠物保留 |
| `DELETE` | `/api/agent/pets/:petId` | 删一只宠物；最后一只返回 `409`，删掉当前形象会自动换下一只 |
| `GET` | `/api/agent/chats?archived=` | `{chats:[{id,kind,title,status,errorCategory,unread,updatedAt,pinned,archived}]}`，置顶的在前，其余新的在前；默认只给没归档的 `side` 行，`archived=1` 只给已归档的 |
| `POST` | `/api/agent/chats` | 新建一个任务（任务行 `kind=side`）；界面上的“新建任务”就是它 |
| `GET` | `/api/agent/heartbeat` | 心跳设置 `{enabled,quietHours,list,intervalMinutes}`；间隔由 `HEARTBEAT_INTERVAL_MINUTES` 配，默认 30 |
| `PATCH` | `/api/agent/heartbeat` | 改 `enabled/quietHours/list`；`quietHours` 是 `HH:MM-HH:MM`，可跨午夜 |
| `POST` | `/api/agent/tasks/stop` | 停下全部在跑和排队的任务卡，返回 `{stopped}`；停完不再调模型 |

任务卡只拆一层（`depth=1`），同一轮共用 `batch_id`，一轮最多 3 张、全账号同时最多 5 张、多出的排队；状态面板显示队列位次。整批结束只回报一条，带结论和成品卡片，`task_batch_reports` 保证幂等。

## 用量上限（A41a）

规则是用户自己写的一行一条（分号分隔同范围的多个周期），例如 `全部: 120点/小时 提醒; 2000点/周 暂停`。范围有 `全部`、`好友:名字`、`群:群名`、`所有好友`、`所有群`；周期是 `小时/天/周`（认 `h/d/w`），动作省略即 `暂停`，另一个是 `提醒`。本任务只有 `全部` 生效。1 点 = 1000 token，暂存为点，`QUOTA_TOKENS_PER_POINT` 可改。

改规则和临时加额只认浏览器 Better Auth 会话：不带会话返回 401，带 ops key 返回 403。改动日志只追加。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/agent/safety-digest` | 本人 Agent 的安全检查记录，按群/私聊合并：`{items:[{sourceKind,sourceId,sourceName,count,lastAt,events}]}`；`hours` 默认 24，最多 168。事件 `task.status_note` 推当前状态条，`safety.digest` 推摘要失效 |
| `GET` | `/api/agent/limits` | 当前规则、预设、本周期用量和改动记录 |
| `PUT` | `/api/agent/limits` | `{text, confirm?}`；调高一倍以上或清空总上限时先返回 `{needsConfirm:true}`，带 `confirm:true` 再存 |
| `POST` | `/api/agent/limits/grant` | `{scope?,period,points}`，加到本周期结束 |

`GET /api/agent/activity` 另带 `quota`（最近一条规则的用量/恢复时间/是否已暂停）和 `batch`（当前批次完成数），供状态面板显示。`context` 是 `{used, window}`：请求者自己的噜噜在该会话（不带 `taskId` 时是主对话）最近一轮第一步送进模型的输入 token 数和那一轮所用模型的上下文窗口，群聊里别人的噜噜不给；服务重启后、或压缩后到下一轮跑完前为 `null`。Agent 只有一个只读工具 `quota_remaining`，改不了规则。
| `GET` | `/api/tasks/:id/history?before=&limit=` | 按轮返回 `{rounds:[{round:{id,status,startedAt,finishedAt,summary},bubbles:[…]}]}`，新的在前 |

任务行 `kind` 是 `main | side | task`：主对话一条；`side` 是用户自己新建的任务，`task` 是主对话派出或认领悬赏开出的后台卡。界面上 `side` 和 `task` 都叫“任务”，按置顶、在跑或等你、最近活动排在一个列表里；`side` 能把一轮回复“发到主对话”，`task` 做完自动回主对话、能停。每条用户消息开一轮，`roundId` 就是这条消息 id；过程事件和气泡都带 `roundId`。状态事件 `agent.state`、`agent.reaction`、`pet.clip` 走该用户的 SSE，状态只有 `idle`、`working`、`waiting`，优先级是 等你 > 干活 > 待机，切换去抖 1.5 秒、每段至少 3 秒、每分钟最多 6 次。`working` 可带 `target:{kind:'domain'|'file'|'connector',…}`；`pet.clip` 带 `petId`、`clip`、`mode`、`minPlayMs`，用户规则命中另有 `ruleId`、`transformId`；`round.finished` 和 history 的 summary 带 `category`（transport_unavailable / permission_denied / connector_missing / upstream_error / invalid_input / stopped_by_user / context_overflow / quota_exceeded）。

## 任务

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/tasks?status=&limit=&cursor=` | 自己发起的任务和所在项目的任务，新的在前；仅运维身份 `ops` 看全部 |
| `POST` | `/api/tasks` | `{prompt, attachments?: string[], projectId?}` → `201 {task}` 或 `202 {task, queuePosition}` |
| `GET` | `/api/tasks/:id` | `{task, plan, messages, deliverables, share?, statusNotes}`；`statusNotes` 是当前安全暂停、恢复和更新重启的顶部状态条；共享会话的 `detail` 不含内部判定原因。私聊和群视图也带 `statusNotes` |
| `POST` | `/api/tasks/:id/messages` | `{text}` 插话/追问；结束的任务在同一工作区开新一轮。文本里可带 `<zing-picks>…</zing-picks>` 机器块（预览选取的元素），前端只在 chip 里显示 |
| `POST` | `/api/tasks/:id/to-main` | `{roundId}` 把这一轮的回复记进主对话（>800 字截断）；只有 `kind=side` 的任务能发，只有它的主人能发，一轮一次 |
| `POST` | `/api/tasks/:id/stop` | 立即取消当前工具与模型调用，任务 `cancelled` |
| `POST` | `/api/tasks/:id/continue` | 重启后被标 `interrupted` 的任务一键继续 |
| `POST` | `/api/tasks/:id/retry` | 换个新工作区按原话重来，自动带上原任务里所有 `uploads/` 附件 → `201/202 {task}` |
| `DELETE` | `/api/tasks/:id` | 真删：对话、文件、交付物、分享、通知、预览与事件记录一并清掉，不能恢复；从该任务建的定时任务保留并留一份附件快照 |
| `PATCH` | `/api/tasks/:id` | `{title?}` 改名（≤ 标题上限）、`{pinned?}` 置顶、`{archived?}` 归档、`{memoryOff?}` 这个对话不记（仅对话主人）；列表按置顶优先 |
| `GET` | `/api/tasks/:id/browser/takeover` | `{active, by?, since?}`；谁在操作浏览器 |
| `POST` | `/api/tasks/:id/browser/takeover` | 只有任务主人/ops 能拿；Agent 的 `browser_*` 工具挂起等交还；15 分钟自动释放 |
| `POST` | `/api/tasks/:id/browser/handover` | `{note?}` 交还；把当前 URL 和留言作为一条用户消息发回 Agent 继续 |
| `WS` | `/api/tasks/:id/browser/screen?quality=auto\|high\|smooth` | 实时画面；二进制是 JPEG，文本是 `{type:"meta", url}` / `{type:"quality", value, auto}`；协议 `Page.startScreencast` |
| `WS` | `/api/tasks/:id/browser/input` | 接管期间才连：`{type:"mouse"\|"wheel"\|"touch"\|"key"\|"text", …}`；独立于画面，卡画面不卡操作 |

助手消息落库前会把本站签名预览地址（`/p/<taskId>/…?exp=…&sig=…`）换成“结果在上面的卡片里”，普通网址不动；`GET /api/tasks/:id` 和共享页返回的也是替换后的文字。

`task = {id, title, prompt, status, pinned, archived, projectId, createdAt, updatedAt, finishedAt, durationMs, queuePosition, plan, deliverables, unread, error?}`。

`status`: `queued`、`running`、`waiting_user`、`interrupted`、`done`、`failed`、`cancelled`。
`queued` 时 `queuePosition` 是 1 起的位次。

`ask_user`（问题可带 2–4 个 `options`）让任务进 `waiting_user` 并释放沙箱 CPU，工作区保留；用户下一条 `POST /messages` 就是回答，任务继续。问题超过 24 小时没回答，任务转 `interrupted`（错误码 `paused`）并按暂停处理，仍可用 `POST /continue` 或直接发消息继续。

`POST /api/tasks` 的 `attachments` 是工作区路径；新建任务前也可以用 `POST /api/uploads`（multipart，字段名任意）暂存，返回 `{files:[{path:"staging/<本人 id>/<token>/<文件名>",name,size}]}`。`attachments` 只能填本人刚上传、由这个接口返回的条目；创建任务和给已有任务发消息都会把暂存文件搬进任务区 `uploads/` 并换成 `uploads/<name>`（暂存 24 小时过期）。

每一次输入都是同一种任务：不再分“快问”和“任务”。但主对话（主人的 `kind: "main"` 会话）只做轻活：闲聊、问事实、读刚传的文件、短文字成稿、单张画图、建定时直接回答，问事实用 `web_search` / `web_fetch` 并在回答里用 `[n]` 标来源。要开沙箱的活（网页、文档、表格、代码、调研）主对话只有 `task_dispatch` 这条路，派出的卡做完后结果回到主对话；卡和临时会话照旧自己开沙箱干活。主对话的工具表因此没有 `shell_run`、`python_run`、`env_request_resources`、`browser_*`、`file_write`、`file_edit`、`deliver`、`preview_*`、`plan_update`，误调时按 `invalid_input` 拒绝并提示派卡。派出的后台卡没有 `task_dispatch`、`task_stop`、`remember`、`catalog_*` 和 `site_propose`，要主人拍板就走 `ask_user` 停在 `waiting_user`；心跳检查卡（`agent_check`）的工具同原来。

任务带 `projectId` 时必须先加入该项目（`ops` 除外）。

任务只有发起人、所在项目成员（只读成员只读）、运维 `ops` 和持有分享链接者能打开；角色 `admin` 本身不等于 `ops`，不是项目成员时打不开别人的私人任务、文件与预览。

## 网页

任务每次 `preview_new`（第一次建网页，名字取 `<title>`）或 `preview_update` 都在同一个网页下追加一个版本，文件存在 `artifacts/pages/<pageId>/v<N>/`。网页归任务主人；查看、恢复、分享、删除都是本人（或 `admin`）。删除是软删，30 天后清。

## 项目空间

项目让同一件事的多个任务共享固定要求和资料。非成员访问项目及其任务一律 404；只有运维 `ops` 能通览所有项目，角色 `admin` 不是项目成员时也一样。只读成员能看项目、资料和其它成员的任务，能在项目里新建任务，但不能改项目内容、不能往别人的任务插话。创建者（owner）永远是编辑者，不能移除。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/projects` | 我加入的项目 `{projects:[{id,name,description,icon,color,role,taskCount,updatedAt}]}`；`ops` 看全部 |
| `POST` | `/api/projects` | `{name, description?, requirements?, icon?, color?}` → `201 {project}` |
| `GET` | `/api/projects/:id` | `{project, members}`；成员或 `ops` |
| `PATCH` | `/api/projects/:id` | 改 `name`、`description`、`requirements`、`icon`、`color`；需编辑权限 |
| `DELETE` | `/api/projects/:id` | 仅 owner/`ops`；项目里的任务保留并脱离项目 |
| `GET` | `/api/projects/:id/members` | 成员列表 |
| `POST` | `/api/projects/:id/members` | `{username, access?: "edit"\|"read"}`，默认 `edit` |
| `PATCH` | `/api/projects/:id/members/:userId` | `{access}`；owner 不可改 |
| `DELETE` | `/api/projects/:id/members/:userId` | owner 不可移除 |
| `GET` | `/api/projects/:id/tasks` | 项目任务（状态、耗时、owner、交付物） |
| `POST` | `/api/projects/:id/tasks` | `{prompt, attachments?}` → `201/202 {task}`；任何成员都可以 |
| `GET` | `/api/projects/:id/files?path=` | 列项目资料 |
| `GET` | `/api/projects/:id/files/content?path=&download=1` | 读/下载资料 |
| `POST` | `/api/projects/:id/files/upload?path=` | multipart 上传；需编辑权限 |
| `POST` | `/api/projects/:id/files/mkdir` | `{path}` |
| `POST` | `/api/projects/:id/files/rename` | `{from, to}`；目标已存在返回 `409 conflict`，不覆盖 |
| `DELETE` | `/api/projects/:id/files?path=` | 删除 |
| `POST` | `/api/tasks/:id/deliverables/:deliverableId/save-to-project` | 把交付物复制进所属项目资料；需编辑权限 |

`project = {id, name, description, requirements, icon, color, role: "owner"\|"edit"\|"read", owner, createdAt, updatedAt}`。

`requirements` 最多 8000 字，任务每次运行都会拼进系统提示。项目资料存放在宿主 `data/storage/projects/<id>/`，任务沙箱把它只读挂到 `/project`。项目资料计入 owner 的存储配额。成员被移出后，自己建的项目任务仍可打开和继续，但 `/project` 不再挂载、项目要求也不再拼入；项目资料对 ta 返回 404。

项目名最长 80 字，说明 2000 字；`icon` 取 `folder|briefcase|flask|pen|megaphone|code|chart|book|rocket|star`，`color` 取 `seal|blue|green|amber|rose|violet|slate`。

## 消息与计划


`message = {id, role: "user"|"assistant", text, createdAt, streaming, attachments?}`。

`plan = {steps: [{id, title, status: "pending"|"running"|"done"|"skipped", detail?, startedAt?, finishedAt?}]}`。
计划由模型首轮 `plan_update` 写，3–8 步；执行中只能改状态和 detail。

## 事件与 SSE

`GET /api/tasks/:id/events`，SSE：

- 先按 `Last-Event-ID`（或 `?after=<seq>`）补发，再 live；15 秒 keepalive 注释行。
- `?until=<seq>`：补发到该序号后关闭连接，用于时间轴回放。
- 每条 `id:` 是任务内严格递增的 `seq`，断线从最后收到的 id 重连即不丢不重。
- 事件统一形状：

```json
{ "v": 2, "id": "uuid", "seq": 12, "ts": "ISO", "kind": "task.token", "payload": { "taskId": "…", "text": "He" } }
```

事件种类和载荷（`payload` 只多不少，前端忽略不认识的字段）：

| kind | payload |
|---|---|
| `task.created` | `{taskId, prompt}` |
| `task.status` | `{taskId, status, queuePosition?, detail?}` |
| `task.token` | `{taskId, messageId, text}` |
| `task.finished` | `{taskId, usage:{inputTokens, outputTokens}}` |
| `task.reasoning` | `{taskId, messageId, text}`：模型思考增量，只进回放和展示，不回灌上下文 |
| `task.reasoning_end` | `{taskId, messageId, durationMs}` |
| `task.failed` | `{taskId, message, category}` |
| `plan.updated` | `{taskId, steps:[…同 plan.steps]}` |
| `step.started` | `{taskId, stepId, title}` |
| `step.finished` | `{taskId, stepId, status:"done"｜"skipped", summary?}` |
| `message.user` | `{taskId, messageId, text, attachments?}` |
| `message.assistant` | `{taskId, messageId, state:"start"｜"end"}` |
| `message.reaction` | `{taskId, messageId, agentUserId, emoji, agentName, image?}`：噜噜对用户消息的回应，`messageId` 是那条用户消息；回复首行的 emoji 由服务端摘掉 |
| `message.bubble.removed` | `{taskId, roundId, messageId}`：同一轮先交付、后发布同一入口页时，入口文件的交付气泡被网页卡取代；前端从该轮删掉这个气泡，history 重载也不再返回 |
| `tool.call` | `{taskId, callId, name, args}` |
| `tool.result` | `{taskId, callId, ok, result?, error?, category?}` |
| `terminal.output` | `{taskId, callId, stream:"stdout"｜"stderr", chunk}` |
| `browser.frame` | `{taskId, mime:"image/jpeg", data: base64, url?}`；回放用低频截图，接管期间不写 |
| `browser.takeover` | `{taskId, state:"start"｜"end", by, durationMs?}`：时间轴上的接管区段 |
| `file.changed` | `{taskId, path, action:"created"｜"written"｜"deleted"｜"renamed", from?}` |
| `ask.user` | `{taskId, questionId, question, options?}`（`options` 最多 4 个） |
| `round.follow_ups` | `{taskId, roundId, items:[{label, prompt}]}`：这一轮之后可能接着问的问题（最多 3 条）；下一条用户消息到来后不再显示 |
| `deliverable.created` | `{taskId, deliverableId, name, path, size, mime}` |
| `preview.ready` | `{taskId, url, path, expiresAt}` |
| `sandbox.claim` | `{taskId, tier:"L0"｜"L1"｜"L2", purpose}` |
| `sandbox.ready` | `{taskId, tier, sandboxId, createMs}` |
| `sandbox.release` | `{taskId, tier, sandboxId, reason}` |
| `log` | `{level, message, category?}` |
| `task.notice` | `{taskId, text, roundId?, refTaskId?}`：一行服务端提示；不启动 Agent，只记进历史 |
| `message.to_main` | `{taskId, roundId}`：这一轮回复已被用户发到主对话 |
| `server.draining` | `{at}`：部署要重启，页面显示“服务器正在更新”并自动重连 |
| `delivery.updated` | `{taskId, roundId, messageId?, ...delivery}`：投递状态变了，`delivery` 形状见下面 |

历史 JSON：`GET /api/tasks/:id/events/history?after=0&limit=200` → `{events, lastSeq}`。

打开对话只发一次历史：`GET /api/tasks/:id/history?limit=30` 返回轮次、提问那句（`user`）、
`liveFrom` 和 `nextBefore`。`liveFrom` 是最早一个还在跑的轮次的 `round.started` seq，没有在跑的
轮次就是日志末尾；之前的事件都在落库表里，客户端从 `liveFrom - 1` 接 SSE 即可。`nextBefore` 是
上一页的 `before`（最早一轮的 `started_at`），到头为 `null`。SSE 的 `after`/`Last-Event-ID`
是排他的；服务端把积压按 5,000 条一页送完再转直播。任务详情
`GET /api/tasks/:id` 也带 `liveFrom`、`lastSeq` 和消息的 `seq`（更早的消息用 `before` 翻）；每条消息带 `reactions`（`{emoji, agent:{userId, name, image}}`）。

外发气泡和轮次上的 `delivery`（`GET /api/tasks/:id`、`GET /api/tasks/:id/history` 和 `delivery.updated` 负载同形）：
`{status, sent, total, channel, category?, code?, attempts, lastAttemptAt, canRetry}`。`status` 是
`queued|sending|sent|failed`；`sent`/`total` 是已发和总段数；`category` 是失败类别（如 `send_timeout`），
`code` 是平台错误码，`attempts` 是尝试次数，`lastAttemptAt` 是 ISO 时间或 `null`。
`send_timeout` 和 `restart_unknown` 是不确定状态：可能已送到，`canRetry` 为 `false`，先确认再决定是否重新发送。

## 工具

`GET /api/tools` 返回目录（`packages/shared` 的 `TOOLS`）。工具由 Agent 循环调用，前端只渲染 `tool.call/tool.result` 卡片。

`ask_user` 让任务进 `waiting_user`，用户下一条 `POST /messages` 就是回答。

## 交付物与预览

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/tasks/:id/deliverables` | 列表 |
| `GET` | `/api/deliverables/id/:id/download` | 按交付物 id 下载（`Content-Disposition`）；任务 owner、运维 `ops`、项目成员或持有分享链接者 |
| `GET` | `/api/deliverables/:taskId/download?path=` | 按任务+路径下载（A3）；分享页要带 `token`，只校验令牌指向的任务，不看发起人现在的角色 |
| `POST` | `/api/tasks/:id/preview` | `{file?}` → `{url, expiresAt}`，预览网关签名链接；网关每请求校验登录态与任务读权限 |
| `POST` | `/api/tasks/:id/share` | → `{token, url}`；重复调用返回同一个 |
| `DELETE` | `/api/tasks/:id/share` | 取消分享 |
| `GET` | `/api/shared/:token` | 登录后只读：`{task, plan, messages, steps, summary, deliverables, owner}` |

分享只读：`steps` 是工具行与步骤状态的精简时间线；交付物给相对 `path`/`name` 和 `download` 地址（`/api/deliverables/:id/download?token=`），不含宿主绝对路径；消息保留换行；不含事件流，也不能 `POST`。

## 文件（A3）

任务路径一律相对任务工作区，`..` 和反斜杠拒绝；路径逃逸（符号链接）返回 `invalid_input`。
目录 777、文件 666（沙箱 uid 10001 与宿主用户互通）。列目录默认隐藏点开头的目录（`.work` 等 Agent 过程文件、`.versions`、`.trash`），`hidden=1` 显示。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/tasks/:id/files?path=&cursor=&limit=&sort=name|mtime|size&direction=` | 列目录；目录在前，分页，`nextCursor` 为 null 表示到底 |
| `GET` | `/api/tasks/:id/files/search?path=<关键字>&limit=` | 按文件名搜，跳过隐藏目录，最多 200 |
| `GET` | `/api/tasks/:id/files/content?path=` | 文本回 `{kind:"text", text, truncated}`；图片/PDF/Office（转 PDF）直接回二进制；其余回 `{kind:"binary", downloadUrl}` |
| `PUT` | `/api/tasks/:id/files/content?path=` | `text/plain` 正文覆盖写入 |
| `GET` | `/api/tasks/:id/files/download?path=` | 强制下载 |
| `GET` | `/api/tasks/:id/files/archive?path=` | 目录或文件打 zip |
| `POST` | `/api/tasks/:id/files/upload?path=` | multipart 多文件；`path` 省略则放 `uploads/`，重名自动加序号；单文件上限 512 MB |
| `POST` | `/api/tasks/:id/files/precheck` | `{sha256,size,name,transform}` → 命中 `{path,size,sha256}`（0 字节克隆），未命中 `{exists:false}`；`transform` 为 `none` / `webp-v1` / `jpeg-v1` / `heic-webp-v1` |
| `POST` | `/api/tasks/:id/files/tus` | tus 1.0.0（`Tus-Resumable: 1.0.0`）。metadata 必填 `filename`、`sha256`、`transform`；`Upload-Length` ≤ 512 MB。完成后 `204/201` 带 `X-Atelier-Stored-Path`（URL 编码的 `uploads/<name>`）；`HEAD/PATCH/DELETE <路径>/<uploadId>` 续传和取消 |
| `POST` | `/api/tasks/:id/files/mkdir` | `{path}` |
| `POST` | `/api/tasks/:id/files/rename` | `{from, to, overwrite?}`；覆盖前自动留版本 |
| `DELETE` | `/api/tasks/:id/files?path=` | 删除前进 `.trash/`，并先自动留版本 |
| `GET` | `/api/tasks/:id/trash` | 回收站 |
| `POST` | `/api/tasks/:id/trash/restore` | `{id}` 还原；重名加序号 |

删除操作在任务区 `.trash/` 留 30 天，过期由每日任务和 `POST /api/admin/trash/purge` 清理。
配额超了返回 `429 quota_exceeded`。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/tasks/:id/versions` | 版本列表 `{versions:[{n, createdAt, reason, reflink, bytes}]}` |
| `POST` | `/api/tasks/:id/versions` | `{reason?}` 手动留版本，返回 `201 {version}` |
| `GET` | `/api/tasks/:id/versions/:n/files?path=` | 某版目录内容 |
| `GET` | `/api/tasks/:id/versions/:n/files/content?path=` | 某版文件内容 |
| `POST` | `/api/tasks/:id/versions/:n/restore` | 恢复；恢复前再留一版 |

版本用 xfs reflink（`reflink: true`）；文件系统不支持时自动普通复制并记 `reflink: false`。
每任务保留最近 20 版。

| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/api/files/share` | `{taskId, path, expiresAt?}` → `{url, expiresAt}`；链接只读、需本人登录 |
| `GET` | `/api/shared-files/:token` | 按 token 读文件或打包目录 |
| `GET` | `/api/storage/usage` | 自己的用量 `{bytes, quotaBytes}` |
| `GET` | `/api/storage/spaces` | 我有权限的共享区（见下） |

共享区：`GET /api/storage/spaces/:name/files`、`/files/content`；授权 `rw` 的还能 `POST /files/upload`、`POST /files/mkdir`、`POST /files/rename`、`DELETE /files?path=`，`ro` 写入返回 403。
管理员：`GET /api/admin/usage`（每人用量、共享区）、`POST /api/admin/spaces`、`PATCH`/`DELETE /api/admin/spaces/:name`。

交付物（不可变副本，写只读权限位）：

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/tasks/:id/deliverables` | 列表 |
| `POST` | `/api/tasks/:id/deliverables` | `{paths:[…]}` 复制进 `deliverables/<taskId>/`，同时留版本 |
| `GET` | `/api/deliverables/:taskId/download?path=` | 下载单文件；省略 `path` 打整包 zip |

文件变动发 `file.changed`；交付物 `deliverable.created` 由调用方（A1）发。

## 铸造与商店（A31）

系统内统一货币“点”，复式记账：每笔 `tx_id` 的流水加起来为 0。余额不能为负；`issuance` 是发放来源，`burn` 接销毁，`escrow` 接铸造预扣和悬赏托管。每个用户分可交易 `user:<id>` 和不可交易 `user:<id>:bound` 两个账户：不可交易额度只付铸造预扣和多要的草稿，先扣不可交易再扣可交易，退款原路回；商店、经营权和悬赏只收可交易额度。

作品（`item_definition`）分角色 `character` 和变身 `transform` 两类。用户铸造的每件固定 10 份，铸造者占 1 份，商店最多卖 9 份，卖完不能补。平台官方作品 `operatorId=platform`：份数和售价在素材清单里逐件配置（份数 10、100、1000 或 `null` 不限），可以上架商店，也可以由活动发放；活动发完为止（`sold_out`），不限份的则人人可领。新手猫是官方角色里的特例：每人一次、免费、不上架，也不进任何扭蛋池。名录里删掉的作品转 `retired`（已发的宠物保留、能照常玩，不再出现在名单和商店）。铸造者是永久的 `creatorId`；用户作品的经营者 `operatorId` 可以转让。买家付的总价 = 当前算力税 + 作者那部分；作者那部分可以是 0 或正整数，改税不动它。算力税销毁：药水按那一个动作的时长、角色按三段默认短片逐段查同一张档位表（3–4 秒 1 点、5–6 秒 2 点、7–8 秒 3 点），税额存库可调、带修改记录。官方作品总价固定（角色 20 点、药水 5 点），平台既收税又是作者，总价不随税变，入账的税按 `min(税, 总价)` 记，其余给平台账户。

`item = {id, kind, creatorId, operatorId, operatorName?, operatorSince, editionSize, issued, remaining, contentHash, manifest, clips, showcasePet, authorPrice, price, platformFee, listed, status, version, createdAt}`；`status` 是 `active`、`frozen` 或 `retired`。用户作品的 `id` 形如 `ZING-C-000001` / `ZING-T-000001`，六位补零且永不复用；平台素材直接用素材 id（如 `cat`）。`manifest = {name, description, attributes, actions, styleVersion, model, aiGenerated}`；`actions` 是 `[{name, durationSec, motion?}]`；变身恰好一个动作（一瓶药水就是一段片子）。`price` 是买家总价，`authorPrice` 是作者那部分，`platformFee` 是当前算力税；官方作品的 `authorPrice` 由总价减税得出。`clips` 里的文件对象带 `fileId` 和 `url`（`/api/mint/media/:fileId`，界面也可用 `/api/mint/media/items|drafts|pets/:id/:name`）；草稿里干净原片的 url 是 `cleanUrl`，预览是带“草稿”水印的 `url`。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/mint/shop?kind=` | 在售且有存货的作品 |
| `GET` | `/api/mint/items/:id` | 作品详情 |
| `GET` | `/api/mint/items?mine=operator` | 我经营的全部作品，含未上架、已售罄、已冻结 |
| `POST` | `/api/mint/items/:id/list` | 经营者上架/改价，`{authorPrice}`，0 或正整数；总价按当前税自动算 |
| `POST` | `/api/mint/items/:id/delist` | 经营者下架，已卖出的照常用 |
| `POST` | `/api/mint/items/:id/buy` | `{expectedPrice, recipient?}` 买一份；价格和当前总价不同返回 409 `price_changed` 并带新 `price`；`recipient` 是用户名时买给对方（`via=gift`），否则买给自己（`via=buy`） |
| `POST` | `/api/mint/items/:id/operator` | `{to, mode:"sale"|"gift", price?}` 经营权转让；卖由买方付价和 10% 手续费（向上取整、至少 1 点），送由送方付 1 点；手续费销毁，剩余份数跟着走 |
| `POST` | `/api/mint/items/:id/freeze` | 管理员冻结：下架、宠物和未喝的药水 `revoked`、穿着的变身清空，账本记 `freeze`/`revoke` |
| `POST` | `/api/mint/items/:id/unfreeze` | 管理员解冻；已吊销的宠物和药水不复活 |
| `GET` | `/api/admin/mint/items?q=&kind=&status=&listed=&limit=&operator=user|platform` | 管理员全量作品搜索（编号或名称）；`operator=user` 不含平台默认角色 |
| `GET` | `/api/admin/mint/taxes` | `{rates:[{kind, slot, amount, updatedAt, updatedBy}], changes:[…]}`，税额和修改记录 |
| `POST` | `/api/admin/mint/taxes` | 改一档 `{kind, slot, amount}`，立即生效并记一条变更 |
| `POST` | `/api/admin/mint/items/:id/tax` | 单件指定税额 `{amount}`，`null` 恢复按表算 |

买角色得到一只宠物，买变身得到一瓶药水。宠物和药水没有转手接口。

### 铸造单

`order = {id, kind, request, slots, basePetId, heldCredits, boundHeld, voucherHeld, payWith, attempts, status, summary, definitionId, deadlineAt, createdAt, jobs, generation, drafts}`；角色单的 `request` 可带 `signatureNote`（用户写的专属动作描述，≤80 字），设计页有独立输入位；铸造师按它定 `request.signature:{name, motion, durationSec}`（3–8 秒的整数。官方角色守 CAST 规矩：圆团、无嘴无四肢、黑色台阶眼，只动头部；用户自设计角色形态自由：可带身体、嘴、尾巴，保留黑色台阶眼，圆团以头部为主、全身可以用肢体或尾巴），做不到时按规矩改写并在 `summary` 写清改成了什么。`signature` 也走文字审核和 motion 校验，用户在摘要和确认框里能改；`draft = {id, files, embedding, check, similarTo, similar, createdAt}`（`similarTo` 非空表示和已有设计撞了，不能确认；`similar` 是 `[{id,name,portrait}]`），文件含 `fileId`、`url`（水印预览）、`cleanUrl`、`coverUrl`、`sha256`、`bytes`。开单时铸造师 Agent 先整理并文字审核，通过后单子直接进 `review` 并带一句中文 `summary` 给用户确认；用户确认后再调生成。生成期间订单是 `drafting`（同一时间只能有一版在跑，再提交 409 `conflict`，不另扣点），出片或失败后回 `review`。终态 `review → minted | abandoned`。`generation` 是最近一次尝试 `{state, error, category, startedAt, finishedAt}`，`jobs` 是这次尝试的作业 `[{action, state, progress, etaSeconds, error, redrawTries}]`（`redrawTries` 是图/片的后台重画次数合计），进度由后端给。角色预扣 20 点，变身预扣 10 点；变身要选自己一只 active 的宠物做底。每人每天（上海自然日）最多 10 单。`payWith:"voucher"` 用一张铸造券抵整单，`"credits"` 用额度，不传时有券先用券、没券用额度；用券时 `heldCredits=0`，放弃或过期退券，确认时券用掉。

前 3 次生成免费，第 4 次起每次另扣 1 点（`mint_extra`，直接销毁，放弃不退）；只能选一个草稿确认。确认时分配编号、`contentHash` 取选中草稿全部文件名的 SHA-256、结算预扣（进 `burn`）并删掉其余草稿。7 天没确认自动按放弃处理，预扣退回、另扣不退。
草稿的 `check = {ok, issues, vision?, upstream?}`：`vision=false` 表示平台模型不能看图、草稿未审核；`upstream` 有值是审核调用没跑完（上游模型出错），草稿文件本身可用，可以确认，也可以稍后重试审核。审核每段片子自动重试 3 次；一直跑不完时这一版不占用户的草稿次数，第 4 次起的另扣点数原路退回，订单回 `review`。

| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/api/mint/orders` | `{kind, request, slots?, basePetId?, payWith?}` → `201 {order}` |
| `GET` | `/api/mint/orders` | 自己的单，新的在前 |
| `GET` | `/api/mint/orders/:id` | 单子和草稿；角色草稿的文件是 `portrait.png`（图）加一段 `idle` 短片 |
| `POST` | `/api/mint/orders/:id/drafts` | 排一版生成，立刻返回 `202 {order, draftId?}`（`draftId` 只在替身管线同步完成时给）；订单此时 `drafting` 且带 `jobs`。进度看 `GET /api/mint/orders/:id` 或下面的事件流。审核没过会在后台换种子重画：定妆图最多 3 次、多角度图最多 2 次、每段视频的审核 1 次（画面检查另有 1 次，分开计数）；一版所有重画合计最多 4 次，到上限按失败处理，原因带“重画到上限”。都不占草稿次数；审核本身投两票（并发），按 A51 的分级算：一票含挡住级问题才算这一票“拦”；两票有没有挡住级不一致再投第三票，按多数定。提醒不算拦，某条提醒过半票提到才显示。原因只取多数那边去重，每一票原文在 `check.votes` 和作业 `audit_result` 里。审核调用每段最多重试 3 次，仍失败时草稿带 `check.upstream`、不重新生成也不占次数 |
| `GET` | `/api/mint/orders/:id/events` | 本人的订单 SSE：每次调度变化推 `data: {type:"order", order}` 全量快照（400ms 合并），10s 心跳；公开队列流不带这些字段 |
| `POST` | `/api/mint/orders/:id/drafts/:draftId/recheck` | 只对带 `check.upstream` 的草稿重跑画面审核，不出新片、不扣次数；已经审过的草稿 409 |
| `POST` | `/api/mint/orders/:id/confirm` | `{draftId}` 确认 → `{order, item}` |
| `POST` | `/api/mint/orders/:id/abandon` | 放弃，退回预扣 |

开单、生成草稿、喝药水要有视频后端（`ZING_GEN_BACKENDS` 为空的 JSON 数组、没配置）否则 `503 generator_not_connected`，开单在扣点之前就查，没接不预扣。铸新角色和换外观还要生图后端（`ZING_IMAGE_BACKENDS`），没配或全都连不上时 `503 image_backend_not_connected`，同样在扣点之前查。

### 铸造师步骤

管理员能看一单里 Agent 每一步的输入输出：

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/mint/admin/orders/:id/steps` | `{steps:[{seq, step, input, output, at}], jobs:[{action, state, backend, errorCategory, error, durationMs, at}]}`，step 有 `collate`、`text_check`、`generate`、`image`、`output_check`、`retry`、`retry_segment`；`image` 记提示词、后端、种子、耗时、审核结果和文件，种子是服务返回的那个 |
| `GET` | `/api/mint/admin/orders?q=&status=&limit=` | 全量铸造单审计列表（编号、用户名或描述搜索），带最近一次尝试的 `error` |

铸新角色会在定妆图之后紧跟一张多角度图（同一图像后端、同样三档尺寸，进画面审核，算同一版不另扣点；用户设计可以有身体、嘴和尾巴，四个角度按定妆图保持一致）。

角色固定三段基础短片：`idle`（3 秒轻摇，首尾都回到定妆图）、`working`（3 秒原地蹦）、`signature`（按角色性格或用户写的 `signatureNote` 提的专属动作，3–8 秒，用户在摘要和确认框里确认、可改）。草稿只含定妆图和 idle，确认之后平台免费排队补 working 和 signature，没出完的状态在 `clips` 里是 `pending: true` 并带 `label`；这两段和 idle 走同一套审核与每段一次的重画，重画还不过就是 `failed: true` 带 `error`，只能在宠物页重拍。事件到短片先看 `resolveClip(petId, event)`（`apps/api/src/mint/constants.ts`），以后按宠物自定义规则也只改这一处。默认角色的基础状态短片由同一角色的宠物共用；`manifest.states` 是状态键到中文名的表，启动时 clips 以素材 manifest 为准，删掉的状态线上也会去掉。

### 铸造队列（管理员）

只有管理员能看，普通用户在自己的单子里看进度；别人的作业只显示“某位用户”、动作名和 80 字订单摘要，不显示动作描述（`motion`）、时长和宠物 id。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/mint/queue` | `{backends:[{id,label,kind,online,reason?,lastOnlineAt,running,queued}], jobs:[{id,position,kind,orderKind,state,progress,etaSeconds,backend,mine,user,action,startedAt,orderSummary,orderId,motion?,durationSec?,petId?}]}`；`kind` 是 `image`（定妆图）或 `video`（短片），`orderKind` 是 `character`/`transform`；离线后端带 `reason`（超时、拒连、HTTP 状态、引擎没起来）和 `lastOnlineAt`（本次启动后没连上过为 `null`），`etaSeconds` 是秒数估算 |
| `POST` | `/api/mint/queue/probe` | 管理员重连：清掉健康缓存、立刻重探一次，返回同上的快照 |
| `GET` | `/api/mint/queue/events` | SSE，`data` 是 `{type:"queue", queue}` 快照，约 400ms 合并一次，10s 心跳 |

### 额度

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/mint/credits` | `{tradable, bound, total, vouchers}`；不再按月发额度 |
| `GET` | `/api/mint/credits/entries?limit=&cursor=` | 自己的流水，新的在前；`limit` 默认 50、最多 200，`cursor` 是上一页最后一条的 `seq`；返回 `{entries:[{seq, txId, account:"tradable"|"bound", amount, reason, ref, createdAt}], nextCursor}` |
| `POST` | `/api/mint/admin/credits` | 管理员发放 `{userId 或 username, amount, tradable?}`；`tradable:false` 进不可交易账户 |

`reason` 取值：`grant`、`checkin`、`daily_task`、`activity_reward`、`invite_reward`（预留）、`mint_hold`、`mint_settle`、`mint_extra`、`refund`、`sale_buy`、`sale_income`、`platform_fee`、`operator_buy`、`operator_sell`、`bounty_hold`、`bounty_pay`、`bounty_refund`、`topup`（充值还没开路由）。

### 宠物、药水与已解锁片段

`pet = {id, ownerId, characterId, name, via:"mint"|"buy"|"gift"|"activity"|"default", paidBy, source, status, createdAt, character, portrait, clips, unlocked}`；`potion = {id, transformId, holderId, via:"buy"|"gift"|"activity", paidBy, source, status:"unused"|"used"|"revoked", usedOnPet, usedAt, createdAt, transform?}`。`source` 是发奖活动 id 或 `defaults`。`clips` 是角色自己的基础三段，`unlocked` 是这只宠物喝过的每瓶药水各多出来的一段 `{id, transformId, name, clips}`；喝药水不改 `portrait` 和基础三段。`currentTransform` 字段旧库还留着，新逻辑不再看它。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/mint/pets` | 自己的宠物 |
| `GET` | `/api/mint/potions` | 自己的药水；每瓶带最近一次生成的 `generation {state, error, category, startedAt, finishedAt, jobs[]}` |
| `POST` | `/api/mint/potions/:id/drink` | `{petId}` 给自己一只宠物喝，立刻 `202 {potion, pet}`，药水进入 `generating`（同一瓶再喝 409 `conflict`）。出片成功后宠物多一段片段（落进 `unlocked`），药水用掉；带外观改动的药水只影响这一段片子，不改宠物定妆图。成品审核失败自动重来一次、不算一瓶，再失败药水回 `unused`，原因留在 `generation.error` 和通知里；审核调用一直没跑完时同样回 `unused`，`generation.category` 是 `audit_unavailable`。同款同角色的另一瓶会搭正在跑的那段（也停在 `generating`）；领跑失败时每个搭车的都退回 `unused`，复用行作废、下一瓶重新排 |

| `POST` | `/api/mint/items/:id/states/:key/retry` | 作者或管理员重拍一段没出成的角色状态（`pending` 或 `failed`），不扣点；这段已在拍时 409 `conflict` |
| `GET` | `/api/mint/items/:id` 的 `clips` | 状态片段带 `pending: true`；出片失败则是 `failed: true` 和 `error`，重拍成功后换回带 `fileId` 的成片 |

### 界面素材

`GET /api/mint/ui/:name` 取 `ZING_DEFAULTS_DIR` 同级 `ui/` 下的铸造页入口动画；缺文件返回 404 并写明“缺少界面素材”（`mint-entry-character.mp4`、`mint-entry-transform.mp4` 和对应 `-poster.png`），只认这些白名单名字。

### 查重

开单整理完、扣点之前，只比结构化设计和提示词，不调用看图模型。撞上就返回 409 `similar_exists`，`message` 点名撞上的作品，带 `{similar:[{id,name,portrait,clips}], tips:[…]}`（最多 3 个），不预扣、不占当天单数。

- 角色：主体动物相同，并且颜色、配饰都高度重合才拦；主体或主色不同直接放行。
- 药水：主体动物、动作意思和提示词都相近才拦；动作或时长不同直接放行。
- 外观槽位完全相同直接拦，不再让模型复核。
- 查重出错按上游出错，开单返回 502 `similar_check_failed`（`retry:true`）。

### 片段复用

同一个角色作品和同一瓶药水的组合只生成一次片子，后面的宠物直接挂现成的那一段，瞬间完成、不占显卡；药水照常用掉，价格照收。

- 复用键只有两样：角色作品 id 和药水作品 id。同一角色的每一份定妆图相同，喝药水也不改定妆图。
- `clip_reuse = {id, characterId, transformId, status, source, potionId, clips, createdAt}`，`status` 是 `generating`（正在出）、`ready`（可复用）、`stale`（作废，不再复用，已挂的片子保留）、`revoked`（作品冻结或撤下，挂着的片子一起撤；领跑的生成失败也作废，等着的药水全部退回）；`source` 是 `drink` 或 `showcase`（作者在自己的宠物上出的展示片、官方药水的灰猫展示片）。
- 只有审核通过、已经交付的片子才进 `ready`；不过的和“审核没跑完”的都不进。同一组合正在生成时，后喝的宠物挂在这条记录上等结果，不另起作业；作业失败按现有规则把药水都退回。
- 角色定妆图换掉、或官方药水素材换掉时，这个组合转 `stale`。
- 管理员可以主动作废：`POST /api/admin/mint/reuse/revoke`，body `{characterId, transformId}` → `{stale}`。
- 官方药水素材放在 `ZING_DEFAULTS_DIR` 同级的 `potions/` 目录（`index.json` + 每瓶一个目录），启动时和角色一起同步，灰猫展示片登记为 `source=showcase`，键用灰猫 `cat`。
- 官方药水配任何官方或新手角色都走这条灰猫键，直接挂现成片子、不排队；配用户铸的角色仍按那只角色的 id 生成。

一瓶药水只出这一段动作视频，喝下只给宠物多一段能播的片子，不换外观。

### 默认角色与官方作品

平台素材放在 `ZING_DEFAULTS_DIR`（角色）和 `ZING_DEFAULT_POTIONS_DIR`（药水）下，每个目录一份 `manifest.json`，`index.json` 管顺序、中文名、`pending`、售价 `price` 和份数 `edition`。`edition` 省略时新建默认 10，写 `null` 为不限；已有行以后启动只改名、价和状态，不覆盖运营改过的份数（暂时只能运维改库）。清单里没有的作品转 `retired`；`pending` 的不出现。角色目录里的 `calico`、`cat-white`、`cat` 是新手猫，其余角色是官方作品。目录为空就是空列表。

角色的 `manifest.json` 可以带 `transparent` 声明透明版素材：`{portrait: {png, webp}, clips: {<状态>: {webm, hevc}}}`，文件名按同目录普通文件校验。WebP/PNG 是透明定妆图（WebP 下发、PNG 兜底），WebM 是 VP9 透明片给 Chromium/安卓，HEVC `.mov` 给 Safari/iOS（在 Mac 上先预乘再编；没编好时 manifest 不写 `hevc`，Safari 回退不透明片和灰底，其余浏览器用 WebM）。透明文件只登记、不改旧文件；没有 `transparent` 的角色照旧用不透明素材。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/mint/starter` | `{available, picked, roles:[{id, name, animal, portrait, portraitFallback?, portraitAlpha?, transparentPortrait?, clips}]}`；`roles` 固定按小花、小白、小灰排 |
| `POST` | `/api/mint/starter/:id` | 从三只新手猫里选一只 → `201 {pet}`（`via=default`）；已经有新手猫的 `starter_taken`，不是小花、小白、小灰的 `invalid_input` |

### 媒体

作品、草稿、宠物短片经只读接口取，URL 已经带在响应里：作品 `clips[].url`/`poster`、`portrait`/`portraitSmall`；草稿 `drafts[].files[].url`/`thumb`/`poster`；宠物 `portrait`/`portraitSmall`、`clips[].url`、`unlocked[].clips[].url`。文件在 `<dataDir>/mint/media/{items,drafts,pets}/<id>/<文件名>`，默认角色的文件留在素材目录。`poster` 是同名 `.jpg` 首帧封面，由生成端出片时一并写入。作品和默认角色登录后可看，草稿只有下单人可看，宠物媒体只有主人可看；支持单段 `Range`。

`item` 另带 `portrait`（1024 详情图）和 `portraitSmall`（384 列表图，旧条目没有）；角色有 `turnaround`/`turnaroundSmall`（多角度图，2×2 正/侧/背，没有就不给）以及 `creatorName`；定妆图母版按生图后端的 `size` 生成（GPU 机配 `2048x2048`），服务端存母版并派生 1024/384 webp，视频参考仍用母版、下发前缩到 768。草稿文件带 `thumb`（384 水印图）。文件项形状 `{name, sha256?, bytes?, url, poster}`。短片交给模型前在服务端先 LANCZOS 缩到 768 方形（`ZING_VIDEO_EDGE`，默认 768，可改 1024）；短片按声明的秒数直接生成对应帧数；交付的片段去掉和首帧重复的末帧、去掉音轨，统一 H.264 yuv420p，供无缝循环。默认成片不许出现嘴、身体、爪子、尾巴；生成提示词里不出现 tail 一词，靠“始终正对镜头”和看图审核防。审核把 6 帧拼成带格号的总览图，附每格红色占比，可选 `ZING_TAIL_CONTROL` 对照图；尾巴一闪、轮廓外毛团都算不过，自动换种子重来。Agent 不提张嘴动作（打哈欠改成困倦闭眼）。

透明角色的响应另有 `portraitFallback`（原不透明图）、`portraitAlpha {png, webp}`、`transparentPortrait: true`；`clips[]` 带 `alpha: {webm, hevc?}`；没有 `hevc` 时 Safari 按不透明片显示。透明片或透明图播放失败时退回 `portraitFallback` 和 `clips[].url`，并撤掉透明底和影子。

### 溯源账本

`ledger_event = {seq, definition_id, pet_id, potion_id, type, from, to, credits, platform_fee, prev_hash, hash, signature, created_at}`；`type` 是 `mint|sale|drink|operator_transfer|list|delist|freeze|revoke|grant`。每条的 `hash` 是对按字段名排序的规范 JSON（含 `prev_hash`）做 SHA-256，`signature` 是服务器 Ed25519 签名（base64）。`ledger_events` 和 `credit_entries` 在库里由触发器禁止 UPDATE/DELETE。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/mint/ledger/pubkey` | `{publicKey}`，SPKI PEM |
| `GET` | `/api/mint/ledger/export?definitionId=` | `{publicKey, complete, events}`；带 `definitionId` 只给这件作品的切片（`complete:false`，逐条仍可验） |

验算函数在 `apps/api/src/mint/ledger.ts` 的 `verifyLedgerChain`，不依赖服务端。整链导出要求从创世起无断号；切片只校验收到的每一条和顺序。

## 悬赏

任何普通任务都能发到公共板；赏金只收可交易点数，发布时进 `escrow`。悬赏没有类型，也不锁作品或转手。接单是人的动作；接单人把活交给自己的噜噜开任务，交付必须挑真实文件或网页版本，交接时复制成不可改的快照。别人只看到交付数量和交付人，内容只有发布者、交付人和介入中的管理员能看。

金额规则完全沿用旧悬赏：多人接单，最好的交付拿 80% 加零头，其余未被标不合适的交付分 20%；无人交付到截止退回发布者；全部标了不合适且无人申请介入，到自动结算时间退回发布者。

### 状态机

`status`：`open` → `settled`、`cancelled`、`expired`；有进行中介入时 `open` 临时进入 `disputed`，裁定后按结果到 `settled`、`cancelled`（全退）或 `part_settled`（各一半），不再回自动结算。

| 状态 | 发布者 | 接单人 | 管理员 |
|---|---|---|---|
| `open` | 取消（仅无人接单）、标不合适、选最好付款、对某份交付申请介入 | 接单、交给噜噜、交付、对自己的交付申请介入 | 只看列表 |
| `disputed` | 补一句说法 | 只有被介入交付的交付人可补一句 | 裁定三选一 |
| `settled`/`part_settled`/`cancelled`/`expired` | 下载已结算交付 | 看结算 | 看 |

时间：`deadlineAt` 默认发布后 7 天，发布时可选 1/3/7/14 天；截止时没有交付立即 `expired` 全额退回。有交付时从截止起再等 7 天（`autoSettleAt`）自动选最早一份合适的交付结算；都被标不合适则退回发布者并 `expired`。进入 `disputed` 后原来的 `autoSettleAt` 不再执行。申请介入的规则：悬赏是 `open`、没到 `autoSettleAt`（没有交付时是没到截止）、至少有 1 份交付、没有进行中的介入；只能对一份交付发起，且必须是发布者或该交付的交付人。

### 结构

`bounty`：

```json
{
  "id": "b_01J...",
  "poster": { "id": "u1", "name": "阿青" },
  "title": "画一只骑车的猫",
  "description": "…",
  "reward": 80,
  "desiredForm": "透明背景 PNG",
  "status": "open",
  "deadlineAt": "2026-12-16T12:00:00.000Z",
  "autoSettleAt": "2026-12-23T12:00:00.000Z",
  "takers": 2,
  "deliveries": 1,
  "my": { "taken": true, "workedTaskId": "t_01J...", "delivered": false },
  "createdAt": "2026-12-09T12:00:00.000Z",
  "updatedAt": "2026-12-09T12:00:00.000Z",
  "settledAt": null
}
```

`my` 只给登录调用者。`poster` 对所有人可见。

`dispute`：

```json
{
  "id": "q_01J...",
  "bountyId": "b_01J...",
  "deliveryId": "d_01J...",
  "openedBy": { "id": "u1", "name": "阿青", "role": "poster" },
  "statements": [
    { "by": { "id": "u1", "name": "阿青" }, "role": "poster", "text": "颜色不对", "at": "2026-12-10T10:00:00.000Z" },
    { "by": { "id": "u2", "name": "小林" }, "role": "taker", "text": "按描述做的", "at": "2026-12-10T11:00:00.000Z" }
  ],
  "status": "open",
  "openedAt": "2026-12-10T10:00:00.000Z",
  "resolvedAt": null,
  "resolution": null
}
```

`openedBy.role` 是 `poster` 或 `taker`。只有一方能补一句；`status` 为 `resolved` 时 `resolution` 是 `{outcome:'taker'|'poster'|'half', note, by:{id,name}, at}`。悬赏在 `disputed` 时，`GET /api/bounties/:id` 的 `dispute` 返回完整结构。

`GET /api/bounties/:id` 的 `bounty.payouts` 在结束态（列表接口不查也不带这个键）（`settled`/`part_settled`/`cancelled`/`expired`）按账本实际入账返回这个结构，未结束是 `[]`。列表项没有 `payouts` 键。结构：

```json
[
  { "to": { "id": "u2", "name": "小林" }, "amount": 64, "reason": "best" },
  { "to": { "id": "u3", "name": "阿吉" }, "amount": 16, "reason": "participation" },
  { "to": "poster", "amount": 20, "reason": "refund" }
]
```

`delivery`：

```json
{
  "id": "d_01J...",
  "taker": { "id": "u2", "name": "小林" },
  "note": "成品两个，网页是可玩的版本。",
  "status": "submitted",
  "rejectedReason": null,
  "best": false,
  "items": [
    { "id": "di_01J...", "name": "cat.png", "mime": "image/png", "bytes": 182300, "kind": "image" },
    { "id": "di_01K...", "name": "第 3 版", "mime": "text/html", "bytes": 24012, "kind": "page" }
  ],
  "deliveredAt": "2026-12-10T09:00:00.000Z"
}
```

`delivery.status`：`submitted`、`rejected`、`best`、`paid`。列表里其他接单人只拿到 `id/taker/status/deliveredAt/itemsCount`。`rejectedReason` 只在 `rejected` 有，发布者必填 1–500 字。`items` 只在发布者、交付人、介入中管理员响应里出现；其他接单人拿到的交付只有 `id/taker/status/deliveredAt/itemsCount`。

可交付来源：

```json
{
  "kind": "file",
  "ref": "deliverable:019a...",
  "name": "cat.png",
  "mime": "image/png",
  "bytes": 182300,
  "createdAt": "2026-12-10T08:50:00.000Z",
  "group": "task",
  "taskId": "t_01J...",
  "taskTitle": "画一只骑车的猫"
}
```

`source.kind` 只有 `file`、`page_version`；以后可新增。`group`：`task`（本悬赏“交给噜噜”任务这次的产出，排第一）、`other_tasks`（自己的其他任务交付物）、`pets`（自己宠物的作品图片/视频）、`pages`。`file.ref` 是 `deliverable:<id>` 或 `pet:<itemId>:<文件名>`；`page_version.ref` 是 `<pageId>@<version>`。

宠物作品已支持：读 `mintMediaDir/items/<itemId>/` 里自己活跃宠物的图片和视频，作为 `file` 来源列入 `pets` 组，和普通文件一样复制快照。作品没有独立文件名时就用「作品名 + 原文件名」。

### 接口

全部要求登录。

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| `GET` | `/api/bounties?tab=open|posted|taken&limit=&cursor=` | — | `200 {bounties, nextCursor}`；`open` 按截止最近，`posted/taken` 按更新倒序；`limit` 1–50 默认 20；游标不透明 |
| `POST` | `/api/bounties` | `{title, description, reward, days, desiredForm?}` | `201 {bounty}`；`title` 1–100、`description` 1–2000、`reward` 正整数、`days` 只能 1/3/7/14（不传 7）、`desiredForm` ≤200 |
| `GET` | `/api/bounties/:id` | — | `200 {bounty}`；有进行中或已裁定介入时带完整 `dispute` |
| `GET` | `/api/bounties/:id/deliveries?limit=&cursor=` | — | `200 {deliveries, nextCursor}`；`limit` 1–50；发布者、交付人、介入中管理员拿全部字段，其他接单人只拿列表字段 |
| `POST` | `/api/bounties/:id/take` | `{}` | `200 {bounty}`；不能自己的、不能重复、`status` 必须 `open` 且未过截止 |
| `POST` | `/api/bounties/:id/work` | `{}` | `200 {taskId, taskUrl}`；只有接单人；同一接单人重复调用返回同一个任务，不重复开。开出的任务要求里写明“最后的成果必须存成文件”（前端同时显示这条） |
| `GET` | `/api/bounties/:id/sources/preview?kind=&ref=` | — | `200 {previewUrl, expiresAt, mime}`；只有接单人，先按 `sources` 校验来源属于自己。`deliverable` 用 `/api/deliverables/id/:id/preview`，`page_version` 用 `/api/pages/:pageId/preview` 的短期签名地址，`pets` 用 `/api/mint/media/items/:itemId/:fileName`；文档类再带 `?page=N` 取页图 |
| `GET` | `/api/bounties/:id/sources?cursor=` | — | `200 {sources, nextCursor}`；只有接单人；`limit` 1–50。这里只列可挑项，交付时才受 `items` 1–10、总大小 ≤ 交付人剩余存储额度（`maxStorageBytes` 减去已用）限制 |
| `POST` | `/api/bounties/:id/deliveries` | `{items:[{kind, ref}], note?}` | `201 {delivery}`；只有接单人；`items` 1–10、每项 ≤32 MiB、总大小 ≤ 交付人剩余存储额度、`note` ≤500；每项重新校验属于调用者并复制快照，超限 `too_large` |
| `POST` | `/api/bounties/:id/deliveries/:deliveryId/reject` | `{reason}` | `200 {delivery}`；发布者；`reason` 1–500；已拒绝可重标（幂等） |
| `POST` | `/api/bounties/:id/settle` | `{deliveryId}` | `200 {bounty, payouts}`；发布者；该交付不能已拒绝 |
| `POST` | `/api/bounties/:id/cancel` | `{}` | `200 {bounty}`；发布者且无人接单 |
| `POST` | `/api/bounties/:id/deliveries/:deliveryId/dispute` | `{statement}` | `201 {dispute}`；发布者或该交付人；`statement` 1–1000；同时通知对方 |
| `POST` | `/api/bounties/:id/dispute/statement` | `{statement}` | `200 {dispute}`；对方补一句，只能一次 |
| `GET` | `/api/bounties/:id/deliveries/:deliveryId/preview` | `?itemId=` | `200 {items:[{id,kind,previewUrl,expiresAt}]}`；发布者、交付人、介入中管理员 |
| `POST` | `/api/bounties/:id/deliveries/:deliveryId/download` | `{}` | `200 {url, expiresAt}`；结算后只给发布者，打包全部项 |
| `GET` | `/api/admin/bounties?status=disputed&limit=&cursor=` | — | `200 {bounties}`，按等待天数倒序；每项 `{id,title,description,reward,poster,openedAt,waitingDays,dispute}`，`dispute` 为摘要 `{id,deliveryId,openedBy,statement}` |
| `GET` | `/api/admin/bounties/:id` | — | `200 {bounty, dispute, delivery}`；`dispute` 完整结构，`delivery` 含 `items`；预览走下面的交付预览接口 |
| `POST` | `/api/admin/bounties/:id/resolve` | `{outcome:'taker'|'poster'|'half', note}` | `200 {bounty, payouts}`；当事人管理员不能裁自己发布的或自己交付的；`note` 1–1000 |

预览：`previewUrl` 指向现有预览网关的短期地址，`expiresAt` 15 分钟；网页按现有来源隔离和响应沙箱打开，文档走 office PDF，图片/视频/文本直接显示。压缩包等无预览的类型 `previewUrl: null`，前端显示“这个类型没法预览”，结算后下载。预览地址是 15 分钟短期签名地址，和「我的网页」预览同一性质：拿到地址的人在有效期内可看。下载接口本身每次校验登录、发布者和结算状态，不能只凭 URL。

### 错误

| code | HTTP | 场景 |
|---|---|---|
| `invalid_input` | 400 | 字段缺失/超长/天数或金额非法/交付项越界 |
| `unauthorized` | 401 | 未登录 |
| `not_owner` | 403 | 不是发布者或对应交付人 |
| `not_taker` | 403 | 没接这一单就调 work/sources/deliveries |
| `not_found` | 404 | 悬赏、交付、来源、预览项不存在 |
| `conflict` | 409 | 状态不允许（已结束、已接、已交付、他人已接单人上限、已介入） |
| `insufficient_credits` | 409 | 可交易余额不够 |
| `too_large` | 413 | 单件或总快照超过存储额度 |
| `storage_unavailable` | 503 | 复制快照时存储失败，事务回滚、无半份交付 |
| `upstream_error` | 502 | 网页版本读取或预览生成失败 |

### 通知

类型：`bounty_taken`、`bounty_delivered`、`bounty_rejected`、`bounty_disputed`、`bounty_dispute_reply`、`bounty_dispute_resolved`（`body` 是人话，`target.outcome` 是 `taker`/`poster`/`half`）、`bounty_settled`、`bounty_expired`、`bounty_admin_overdue`；`target={type:'bounty', bountyId, deliveryId?}` 跳 `/bounties/:id`；3 天催办用 `{type:'admin_bounty', bountyId}` 跳 `/admin/bounties/:id`。介入超过 3 天只给全部管理员各发一次 `bounty_admin_overdue`。

### 页面与接口

| 页面 | 用到的接口 |
|---|---|
| `/bounties` | `GET /api/bounties?tab=open|posted|taken` |
| `/bounties/new` | `POST /api/bounties` |
| `/bounties/:id` | `GET /api/bounties/:id`、`GET /api/bounties/:id/deliveries`、take/work/cancel/settle/dispute |
| `/bounties/:id/deliver` | `GET sources`、每项 `GET sources/preview`、`POST deliveries` |
| `/bounties/:id/deliveries/:deliveryId` | 预览、reject、dispute、download |
| `/admin/bounties` | `GET /api/admin/bounties?status=disputed` |
| `/admin/bounties/:id` | `GET /api/admin/bounties/:id`、`GET .../deliveries/:deliveryId/preview`、`POST /api/admin/bounties/:id/resolve` |
| `/bounties/:id/dispute` | `POST dispute`、`POST dispute/statement` |

### 存储与清理

快照放 `<dataDir>/bounties/<bountyId>/<deliveryId>/`，计入交付人存储额度；文件名清洗后保存，另记来源 ref。悬赏结束 30 天后由现有每日清理任务删目录和快照行；发布者已下载的包不受影响。

## 网页与能力

契约语义照 Open Artifacts 的 `packages/server-sdk/src/frame/`（Apache-2.0）实现。SVG 清洗用 DOMPurify（MPL-2.0 OR Apache-2.0）和 jsdom（MIT），两者进 `@cellar/api` 的生产依赖，安装约 6.3 MB。

网页在 `public/.artifact.json` 里声明能力（Open Artifacts / Claude Artifact 的写法），发布时校验后整份存进 `page_versions.manifest_json`；下面以当前版本的清单为准。清单最多 4 KB。不认识的顶层字段和不服务的能力忽略，认识的写错直接拒。运行时是 `window.claude.use(name)`，`use` 在没声明、没登录、拒绝时都返回 `null`。

```json
{"capabilities":{"db":{"rules":[{"path":"votes","read":"view","write":"self"},{"path":"votes/{self}","read":"view","write":"interact"}]},"user":{"scopes":["profile"]},"network":{"origins":["https://api.open-meteo.com"]}}}
```

`db.rules` 按路径和 `{self}` 子树给层级，层级从低到高是 `view`、`interact`、`admin`、`owner`，`self` 表示谁都不算（只在自己那段子树里生效）。不写规则时默认所有人能读、登录用户能改；`data/users/<id>/` 始终只给本人。规则在服务端判，前端传来的路径一律重新校验。文档是 JSON 对象，单文档 256 KB，每页 50 MB，并算进作者的 `maxStorageBytes`，超了 409；拒绝的读像文档不存在，拒绝的写是 400 `invalid_argument`。

`user.scopes` 只有 `profile`（名字、头像、搜索）和 `email`。`network.origins` 只收 https、不写路径、不收通配符，最多 10 个；私有地址、`localhost`、`.local` 和单段局域网名都不收。

分享链接没撤时，任何登录用户都能看详情、预览当前版和读写允许的 `db`；撤销后旧令牌立刻失效：元数据 410，预览网关内容与非作者接口 404；撤销本身幂等。再分享要显式 POST，新令牌与旧的不同。非作者不能预览历史版本。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/pages/:id/db/doc?path=` | `{exists,data?}`，读不到 `{exists:false}`；`data` 是 JSON 对象 |
| `POST` | `/api/pages/:id/db/acquire` | `{path,holder,ttlMs?,data?}`，租约；占用中 `{acquired:false}` |
| `GET` | `/api/pages/:id/db/query?path=&spec=` | `{docs:[{id,data}]}`，`spec` 是 `{where,orderBy,limit}` 的 JSON |
| `PUT` | `/api/pages/:id/db/doc` | `{path,data,merge?}`；读得到、写得进才动 |
| `POST` | `/api/pages/:id/db/doc` | `{path,data}` → `{path}`，id 由服务端生成 |
| `DELETE` | `/api/pages/:id/db/doc?path=` | 204，幂等 |
| `GET` | `/api/pages/:id/stream` | SSE；`hello` 后 `POST /api/pages/:id/stream/:stream/subscribe` 订阅文档或查询，改动推 `db`，发布推 `artifact` |
| `POST` | `/api/pages/:id/sample` | NDJSON 流：`input` 是字符串或 `[{role,content}]` 消息（user 开头和结尾，合计 ≤ 256 KiB），`system?`、`format?:"json"`，行是 `{type:"text",delta}`、`{type:"done",text,truncated}` 或 `{type:"error",code,message}`；按查看人自己的账户额度预查并记账，每人每页每小时 30 次 |
| `GET` | `/api/pages/:id/sample/limits` | `{maxPromptBytes,modelTiers}` |
| `POST` | `/api/pages/:id/publish` | `{html,version}` → `{version,title}`；同内容返回当前版，变了才追加手动版；版本对不上 409 `conflict`，只有作者能发 |
| `POST` | `/api/pages/:id/assets` | `{name,type,data(base64)}` → `{asset}`；SVG ≤ 2 MB 会清洗，CSS/JS ≤ 16 MB，其余 ≤ 20 MB，文本要 UTF-8 |
| `GET` | `/api/pages/:id/assets` | `{assets,usage}`；非作者只看自己传的 |
| `DELETE` | `/api/pages/:id/assets/:id` | 幂等；删自己的，作者能删所有 |
| `GET` | `/api/pages/:id/grants` | 自己对这页的授权，`{grants:[{capability,detail,grantedAt}]}` |
| `POST` | `/api/pages/:id/grants/:capability` | 记下同意，`capability` 是 `sample`、`network`；没声明 400 |
| `DELETE` | `/api/pages/:id/grants/:capability` | 撤销，204 |
| `POST` | `/api/pages/:id/preview` | `{file,version?}` → 签名地址；带旧版本只预览，不发新版 |
| `POST` | `/api/pages/:id/restore` | `{version}` 把旧版追加成一个 `restore` 新版本 |
| `GET` | `/api/pages/:id/diff?from=&to=` | 两个版本的改动，文本文件逐行 |
| `GET` | `/api/pages/:id/download` | 当前版本的整包 ZIP |
| `GET` | `/api/pages/share/:token` | 分享的元数据和地址，要登录；已撤销回 410 `closed` |

网关给网页注入 `/__claude.js`，并在 `/_blob/<id>` 出素材。外壳打开网页时带 `?__claude=<每次加载新生成的 nonce>`，消息只认这一个 iframe 的 `contentWindow` 和这个 nonce。

## 活动

活动按上海自然日算“一天”（`Asia/Shanghai`，无夏令时）。`activity = {id, kind, title, startsAt, endsAt, period:"daily"|"once", condition, rewards, autoGrant, claimed, eligible}`；`kind` 是 `checkin`、`daily_task`、`campaign`、`invite`（邀请只预留），`condition` 目前只有 `message_today`（今天自己发过至少一条消息，主对话/旁聊/私聊/群聊都算；助手和访客不算）。默认有每日签到和“今天和噜噜聊一句”两个活动，各 1 点可交易额度；新人礼是 `auto_grant` 的 once 活动，注册用户第一次访问额度/活动/铸造接口时自动发 3 张铸造券，幂等。

奖励项：`{type:"credits", amount, tradable}`、`{type:"mint_voucher", count}`、`{type:"potion", transformId}`、`{type:"pet", characterId}`；列表里引用的作品会带 `preview:{portrait, clip?}` 给界面。发宠物/药水记 `grant` 账本；份数按作品自己的 `editionSize` 走：`null` 不限量，数字的扣到 0 为止（超了 `sold_out`，整次领取连同其它奖励一起回滚）。用户作品仍是 10 份。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/activities` | 进行中的活动，带今天领没领、现在能不能领 |
| `GET` | `/api/admin/activities?status=active\|ended\|all` | 管理员全量活动，带领取人数 |
| `POST` | `/api/activities/:id/claim` | 领取，返回实际发了什么；重复/并发只发一次 |
| `POST` | `/api/admin/activities` | 管理员建活动 `{kind, title, period, rewards, startsAt?, endsAt?, condition?, id?, autoGrant?}` |
| `POST` | `/api/admin/activities/:id/end` | 管理员结束 |
| `POST` | `/api/admin/activities/:id/grant-all` | 给所有注册用户各发一次，重复调用跳过已领，返回 `{granted, skipped}` |

## 共建

登录用户可看大厅、详情和提交，可提卡、点赞、留言、认领、放回、提交和投票；管理员专属接口在 `/admin/cobuild/*`。所有 ID 都是 UUID，时间是 ISO-8601 UTC。结束的共建仍可读，但不能认领、提卡或投票（`ended`）。

### `GET /api/cobuild`

大厅。返回 `{ builds: [...] }`，每项：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id`、`title`、`summary` | string | 共建和一句话简介 |
| `mode` | `timed` \| `goal` \| `long` | 收官方式 |
| `status` | `live` \| `closed` | 进行中 / 已收官 |
| `progress`、`goal` | number | 血条当前 / 目标 |
| `closesAt` | string \| null | 限时共建的截止时间 |
| `queued` | number | 排队检查的提交数 |
| `working` | `{ name, portrait }[]` | 最近在干活的噜噜，最多 3 个 |
| `next` | string | 官方写的“下一步”（可能为空） |

### `GET /api/cobuild/:id`

详情。`200` 返回 `{ build, mine, cards, submissions, votes, reports }`：

- `build`：`id`、`title`、`brief`、`mode`、`status`、`progress`、`goal`、`closesAt`、`summary`、`next`（下一步）、`card`（项目卡正文）、`official`、`pageId`、`pageVersion`、`shareToken`、`buildTaskId`（官方噜噜的会话 id）。
- `mine`：自己在这个共建里手上的那张卡 `{ claimId, cardId, sideTaskId, deadlineAt }`，没有为 `null`；`claimId` 用来放回，`sideTaskId` 是做这张卡的临时会话，过了 `deadlineAt` 没交会自动放回。
- `cards`：任务板，最多 200 张，按点赞降序；字段 `id`、`type`、`title`、`goal`、`acceptance`、`paths`、`size`、`core`、`points`、`status`、`likes`、`needsVote`、`needsDep`、`proposer`、`claimant`、`notes`、`createdAt`。
- `submissions`：最近 50 份，字段见下。
- `votes`：最近 10 个，字段见下（含选项、计数、自己的选择）。
- `reports`：最近 10 份战报 `{ id, kind, body, createdAt }`。

`404 not_found`：没有这个共建，或是还没开题的草稿（管理员可见）。

### `GET /api/cobuild/:id/events`

共建的 SSE 流，复用任务事件格式，只发这个共建的 `cobuild.*`。断线用 `Last-Event-ID` 续传；别的进程的游标回 `resync` 让页面重拉。登录即可读进行中和已收官的共建；草稿只有管理员能读。每 30 秒复核状态和登录，权限没了就断开。

点到的卡发 `cobuild.card`（`status` 为 `like` / `open` / `rejected` / `done`，点赞带 `likes`）、留言发 `cobuild.card_note`、每票发 `cobuild.vote`（`status: 'ballot'`，带 `counts`）；检查、预览、审核、合并、投票开关沿用已有事件。`cobuild.abuse`、`cobuild.model_use` 暂不转发。

大厅另走 `/api/events` 的 `cobuild` 提示 `{ buildId }`，只在开放、关闭、大厅文案、认领、交回、提交、检查完成和合并时发。

### `POST /api/cobuild/:id/cards`

提卡。请求体：`type`（`feature` \| `bugfix` \| `research` \| `contest` \| `trial`）、`title`（≤60）、`goal`（≤500）、`acceptance`（≤500）、`paths`（≤12 条 glob）、`size`（`S` \| `M`，缺省 `S`；其他值 400）、可选 `needsDep`。`201` 返回 `{ card }`，状态 `proposed`。错误：`invalid_input`、`ended`、`daily_cap`、`card_limit`。

### `POST /api/cobuild/:id/cards/:cardId/like` / `POST .../notes`

点赞幂等；`{ likes }`。留言体 `{ text }`（≤200），`201 { ok: true }`。两者只在进行中的共建可写，结束后 `409 ended`。

### `POST /api/cobuild/:id/cards/:cardId/claim`

认领。`201` 返回 `{ claimId, sideTaskId }`；会开一个 `side` 任务和工作区。比稿卡最多 5 人同时做，第 6 人 `contest_full`。错误：`ended`、`not_found`、`conflict` / `card_taken`（普通卡已被拿走）、`claim_taken`、`claim_cap`、`contest_full`、`trial_not_claimable`。

### `POST /api/cobuild/claims/:claimId/release`

放回自己的卡。`200 { released: true }`；`404` 没有这张认领；`403` 不是本人；`409 conflict` 已经放回过，或还有提交在检查/审核/投票。内部自动放回（超时、收官）对已放回的保持幂等。

### `POST /api/cobuild/submissions`

提交本卡工作区。体：`{ sideTaskId, description }`。`202 { submissionId, status: 'checking' }`。检查异步；`403 outside_scope` / `protected` / `needs_dep`，`400 invalid_input` / `too_many_lines` / `too_many_files`，`409 conflict`（不在本卡或没有改动）。

### `GET /api/cobuild/submissions/:sid`

`{ submission: { id, cardId, userId, author, pet, description, status, changedFiles, changedLines, previewKey, pageVersion, branch, createdAt, checks }, diff }`。状态 `checking` / `check_failed` / `reviewing` / `voting` / `merged` / `rejected` / `reverted` / `banned`；部署冲突时也可短暂是 `conflict`。

### `GET /api/cobuild/cards/:cardId/notes`

卡的留言 `{ notes }`；卡不存在 404。

### `POST /api/cobuild/submissions/:sid/report`

举报恶意提交。体 `{ note? }`。`200 { rolledBack }`：合过的先回滚再查。

### `GET /api/cobuild/:id/votes` / `GET /api/cobuild/votes/:vid`

投票和计数。`vote` 字段：`id`、`kind`（第一期只开 `contest` 和 `next`；`direction` 预留）、`options`（`{ id, label, description, previewKey? }[]`）、`closesAt`、`status`、`result`、`counts`（`{ optionId, n }[]`）、`myOptionId`（没投为 `null`）。

### `POST /api/cobuild/votes/:vid/ballot`

体 `{ optionId }`。`200 { voted: true }`。一人一票、不能改；到 `closesAt` 即拒，不等定时结算。错误：`already_voted`、`invalid_input`、`conflict`（投票没开或已结束、已过截止）、`ended`（共建结束）、`not_found`。

### `POST /api/cobuild/:id/next`

官方 lead/open 会话或管理员写“下一步”。体 `{ taskId, next }`（≤300）。`{ next }`；`403` 不是本人会话、不是 lead/open 或不属于这个共建，`404` 没有这个会话。

## 管理

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/admin/overview` | 整机 CPU/内存/磁盘、运行中任务、排队、沙箱 |
| `GET` | `/api/admin/sandboxes` | 沙箱列表 + 实时 CPU/内存 |
| `POST` | `/api/admin/sandboxes/:id/resize` | `{cpu, memoryMb}` |
| `PATCH` | `/api/admin/users/:id/quota` | 同 `PATCH /api/admin/users/:id` |
| `GET` | `/api/admin/tasks` | 全部任务，带 owner |

## 会话与后台执行

- 任务在服务端跑，SSE 断开不影响；同一任务多个标签页都能收到事件。
- 同一用户的并发任务超过 `quota.maxConcurrentTasks` 时任务进 `queued`，`queuePosition` 如实给位置。
- 每用户默认并发 10，管理员可改。API 重启时运行中的任务标 `interrupted`，历史完整；`continue` 复用同一工作区。

## 健康

`GET /healthz`（匿名）→ `{status, version, model, modelKey, exec, staging, queue, running, tasks, uptimeMs, now}`。`exec` 是 `{mode:"sandboxd"|"local-fallback"|"down"}`，如实报告执行层；`staging` 只给暂存区的用户数与文件数，明细在管理员接口。

`GET /api/admin/staging`（管理员）→ `{entries:[{path,size,mtime}], total}`，暂存区最多 500 条，新的在前。

## 快问的替代

快问已并入任务，没有独立的 `/api/quick` 接口和表；旧的 `/q/:id` 页面地址也不再提供。回答里的 `[n]` 引用对应这一轮 `web_search` / `web_fetch` 工具结果，前端在回答下面列出编号、标题和网址。

## 定时任务

`schedule = {id, title, prompt, cron, timezone, status, nextRunAt, lastRunAt, sourceTaskId, projectId?, runs}`。
`cron` 是 5 段（分 时 日 月 周），时区默认 `Asia/Shanghai`。调度器随 API 启动，重启后对错过的一个时段补跑一次。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/schedules` | 自己的定时任务，含最近 10 次 `runs:[{id,taskId,status,error,scheduledFor,createdAt}]` |
| `POST` | `/api/schedules` | `{prompt, cron, timezone?, title?, sourceTaskId?, projectId?}` → `201 {schedule}` |
| `GET` | `/api/schedules/:id` | `{schedule}` |
| `PATCH` | `/api/schedules/:id` | 改 `status:"active"\|"paused"`、`cron`、`timezone`、`title`、`prompt` |
| `POST` | `/api/schedules/:id/run` | 立即跑一次 → `202 {taskId}` |
| `DELETE` | `/api/schedules/:id` | 删除 |


从任务设为定时时带 `sourceTaskId`，会沿用该任务上传的附件和项目空间。显式带 `projectId` 时必须先加入该项目，否则 404。每用户最多 `MAX_ACTIVE_SCHEDULES` 个启用中的定时任务，cron 两次触发间隔不得短于 `MIN_SCHEDULE_INTERVAL_MINUTES` 分钟（均返回 `quota_exceeded` / `invalid_input`）。每天由定时触发的任务超过 `MAX_SCHEDULE_RUNS_PER_DAY` 时跳过该次，记一条 `skipped` 运行并给用户发站内通知；手动 `/run` 不计入。

运行记录 `runs[].status` 为 `created`、`error` 或 `skipped`。

管理：

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/admin/schedules` | 所有人的定时任务，带 owner |
| `PATCH` | `/api/admin/schedules/:id` | `{status:"active"\|"paused"}` |

## 反馈

`feedback = {id, text, page, appVersion, device, images, status, note, user, createdAt, updatedAt}`。`status` 取 `new`、`seen`、`fixed`、`wontfix`；`images` 是用户主对话 `uploads/` 下的图片路径，用 `GET /api/admin/feedback/:id/image/:n` 查看。`device` 是客户端带上的 UA、视口和深浅色，`page` 是进入反馈页时的站内来源路由。

| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/api/feedback` | `{text, images?, page?, appVersion?, device?}`；文本必填、≤4000 字，图 ≤3 张且按文件头校验是图片 |
| `GET` | `/api/admin/feedback?status=&before=&limit=` | 管理员按状态筛选、时间倒序、游标分页（`before=<createdAt>:<id>`） |
| `GET` | `/api/admin/feedback/:id` | 详情 |
| `GET` | `/api/admin/feedback/:id/image/:n` | 第 n 张图，原样返回；HEIC 转 JPEG，20 MB 上限 |
| `PATCH` | `/api/admin/feedback/:id` | `{status?, note?}`，备注 ≤2000 字；非法 `status` 400 |

普通用户只能提交和看到自己刚提交的返回，列表接口仅管理员可用（403）。

## 通知

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/notifications?limit=&scope=system` | `{unread, notifications:[{id,kind,title,body,taskId,dmId,groupId,scheduleId,target,read,createdAt}]}`；`target` 是 `{type, …}`（`main/side/task/dm/group/group_settings/contacts/messages/schedule/quota/mint_order/pet/potions/pets/machine/transfers/bounty/none`），三处点击都按它跳转，`none` 留在通知页 |
| `POST` | `/api/notifications/read` | `{ids?, scope?}`；省略 ids 全部已读，`scope: 'system'` 只标通知页 |

网页上的入口：消息页标题行右侧的铃铛（有未读时带数），电脑上还有左栏左下角的“通知”；「我的」卡片里不放通知。`/notifications` 没有站内历史时返回落到消息页。

通知页取 `scope=system`，只排掉有可见去处的：私聊和群聊消息、主对话里的转问卡和安全卡、群自身额度触发的那条。私聊“想找本人聊”、私聊额度提醒、群邀请/加入/退出/群主/改名/静音、群用途提醒、全账号额度、药水、交换、悬赏、共建、好友请求、被移出群都留在列表；任务和定时有自己的页面，也不进列表。

定时任务结束（done 或 failed）产生一条通知。其它任务在完成、失败或进入 `waiting_user` 时，如果本人没打开该任务页（没有活动的任务 SSE），也会产生一条；打开着不重复打扰。

同一个人短时间内连续完成或失败的后台卡会合成一条：静默 20 秒后发送，最多等 2 分钟。标题写件数和结果，正文逐件带最后一句结论或失败原因，文末附一个链接，不写发送者名字前缀。`waiting_user` 的标题点明是哪件事，正文带 `ask_user` 的问题本身；同一问题一小时内不重发。心跳通知的标题取正文首行，定时通知不带“定时跑完了”外壳。

通知同时发给用户的 webhook：`PATCH /api/auth/me` 的 `notifyWebhook`（空串关闭）。企微/飞书地址按各自机器人格式发送，其他地址发 JSON。


Web Push（HTTPS 或 localhost 才有）：`GET /api/push` → `{publicKey, subscribed, reachable}`（`reachable` 是服务端经代理能否连到推送服务）；`POST /api/push` 提交浏览器 `PushSubscription.toJSON()`；`DELETE /api/push` `{endpoint}` 退订。同一批通知事件的系统推送走它，VAPID 密钥在数据目录，代理是 `PUSH_PROXY`（`none` 直连）。

## 模板

`template = {id, title, description, prompt, slot, icon, builtin, public, uses, owner, createdAt}`。`slot` 是要求用户上传的文件位说明。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/templates` | 全员可见 + 自己的模板 |
| `POST` | `/api/templates` | `{title, description?, prompt, slot?, icon?, public?}` |
| `PATCH` | `/api/templates/:id` | 本人或管理员；可改 `public` |
| `DELETE` | `/api/templates/:id` | 本人或管理员；内建模板只给管理员删 |
| `POST` | `/api/templates/:id/use` | 用一次，`uses` +1 |

管理员：

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/admin/templates` | 管理员看全部模板 |

## 连接器（A40）

用户在噜噜页的「能力与连接」里装 MCP、技能或邮箱；连接器属于用户，装了就给这个用户的 Agent 用（每个用户只有一个 Agent，宠物只是形象）。典藏目录在 `GET /api/connectors` 的 `catalog`；任意来源也能装。令牌 AES-256-GCM 加密存库，响应只给末 4 位。工具结果里出现令牌原文时打码成 `••••后四位`。

失败带 `code: "connector_error"` 和 `category`，六类之一：`not_installed`、`token_invalid`、`egress_blocked`（详情里有域名）、`connect_failed`、`upstream_error`、`disconnected`。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/connectors` | 已装列表（含 `tools`、`domains`、`error`、`hint`、`license`、`enabled`）和精选目录 |
| `POST` | `/api/connectors/preview` | `{catalogId}`、`{url, fields?}`、`{npm, fields?}` 或 `{git, commit?, fields?}`（`url` 或 `git` 可填 github.com 仓库根、`/tree/`、`/blob/…/SKILL.md` 或 raw 地址按技能装），连一次并列出告知页四件事和工具；返回 `previewId`（15 分钟有效）和一句人话的 `license` |
| `POST` | `/api/connectors/preview/skill-zip` | multipart `file`，zip 根或唯一子目录里要有 `SKILL.md` |
| `POST` | `/api/connectors` | `{previewId, domains?}`，装好并立刻测试 |
| `PATCH` | `/api/connectors/:id` | `{values}` 改令牌、`{domains}` 改出网名单（改令牌后自动重测）、`{enabled}` 开关 |
| `DELETE` | `/api/connectors/:id` | 断开并删令牌 |
| `POST` | `/api/connectors/:id/test` | 重连测试 |
| `GET` | `/api/connectors/:id/diff` | 工具增删和当前域名 |
| `POST` | `/api/connectors/:id/update` | 确认差异，按新工具/新提交继续 |

版本：npm 包、技能提交号在预览时锁死；远程 MCP 的地址只应用于安装时声明的域名（沙箱出网代理的 3129 端口），被拦时报 403（或 407）。远程 MCP 由 API 代连；stdio 服务在用户沙箱里以 uid 10002 运行，令牌只进那个进程的环境变量，Agent 的 shell 读不到。工具以 `connector:<连接器 id 前 8 位>/<工具名>` 交给这个用户的 Agent；`tool.call` 和 `tool.result` 带 `connectorId`。只有任务主人自己发起的轮次会带连接器工具，外人在项目里插话的轮次不带。

### 说话风格

从自己装的技能里选一个当说话风格。设定后后台提炼一次（用户自己的额度），规则作为稳定偏好注入所有对话；任务卡产物不套。技能更新会重提炼，关掉或卸载会清掉。提炼状态走用户 SSE 的 `style {}` 事件；收到就重拉 GET。

`StyleView = {connectorId, skillName, status, rule, errorCategory?, message?, updatedAt}`；`status` 是 `extracting`、`ready`、`failed`，失败类别只用 `invalid_input`、`connector_missing`、`skill_empty`、`connect_failed`、`permission_denied`、`quota_exceeded`、`upstream_error`。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/speech-style` | `{style: StyleView \| null}` |
| `PUT` | `/api/speech-style` | `{connectorId}`，开始提炼；换一个直接覆盖 |
| `DELETE` | `/api/speech-style` | 取消 |
| `POST` | `/api/speech-style/refresh` | 重新提炼；技能已关/已删则清掉并返回 `{style:null}` |

错误体统一 `{error:{code:'speech_style_error', category, message}}`；缺参 400 `invalid_input`，找不到/未启用 409 `connector_missing`。正文空和提炼失败都返回 202 `{style}`，`status` 为 `failed`，按 `errorCategory` 区分 `skill_empty`、连不上、权限、额度、上游。

## 自带模型（A42）

用户自己的 OpenAI 兼容服务商。Key 用 A40 的加密（`connector_secrets` 同款 AES-256-GCM，独立 `model_provider_keys` 表），响应只给末 4 位，日志和 Agent 上下文都没有原文。地址默认只收公网 https；管理员可以用 `PUT /api/admin/model-nets` 放行 CIDR（本地 Ollama），每次请求前重新校验。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/models` | 服务商列表（`hint`）、当前选择、放行网段 |
| `POST` | `/api/models/providers` | `{name?, baseUrl, key}`，调一次 `/models` 列模型 |
| `POST` | `/api/models/providers/:id/test` | 重列模型 |
| `DELETE` | `/api/models/providers/:id` | 删除（当前选择回到平台，如果选的是它） |
| `PUT` | `/api/models/choice` | `{providerId, model}`，自定义模型名也行 |
| `DELETE` | `/api/models/choice` | 回平台模型 |
| `GET`/`PUT` | `/api/admin/model-nets` | 管理员放行网段，bad 里的不合规范 |

错误 `code: "model_error"`，`category` 是 `key_invalid`、`connect_failed`、`model_not_found`、`rate_limited`、`upstream_error` 之一。用户的模型坏了**不回落**平台模型，任务失败并如实报这一类；`task` 的 `modelSource` 和 `task.finished` 事件记 `platform` 或 `own`，用量照旧记，自带模型不计费。

## 盲盒和个人间转手（A46）

官方角色和药水不再直购；商店首屏是盲盒机，下面是别人的挂单和别人作品直购。开一次用可交易点（角色 10、药水 3）或一张券。三档概率 80/17/3，按人按机器保底：第 10 次必出稀有或隐藏，第 30 次必出隐藏。一次开盒一个事务，`idempotencyKey` 保证双击只开一次。重复角色再发一只同样的宠物，药水也是每次一瓶，多出来的可以卖、送、换。集齐一台送头像框，出现在 `agent.frames`。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/mint/machines` | 机器、款、概率、保底剩余 |
| `GET` | `/api/mint/machines/:id` | 单台详情 |
| `POST` | `/api/mint/machines/:id/open` | `{idempotencyKey, payWith: credits\|voucher}` |
| `GET` | `/api/mint/opens` | 自己的开盒记录 |
| `POST` | `/api/mint/gift` | `{kind: pet\|potion, id, to, confirmActive?}` |
| `GET` | `/api/mint/users/:username/assets` | 对方可交易的东西 |
| `GET`/`POST` | `/api/mint/resale` | 挂单列表（不含自己的）/ `{kind,id,price}` 挂单 |
| `POST` | `/api/mint/resale/:id/buy`、`/cancel` | 买、撤单 |
| `GET`/`POST` | `/api/mint/trades` | 交换列表 / `{to, giveKind, giveId, wantKind, wantId}` |
| `POST`/`DELETE` | `/api/mint/trades/:id` | `{accept}` 接受或拒绝 / 发起方撤回 |
| `GET`/`POST` | `/api/admin/blind/machines`、`/entry` | 管理员建机器、改价、停用、设档 |

基础款池只收圆团：带身体的官方角色列在 `apps/api/src/mint/body-characters.ts`，启动种子会删掉它们的旧池条目；`retired` 的条目同样清掉。管理员手动加回的条目会标记保留、重启不清；新手三猫永不入池。主题机三台：十二生肖、森林动物、水里的朋友，档位和成员由种子显式配置。新手猫不能转；最后一只宠物不能送/换/卖；正在当头像的宠物要 `confirmActive: true`。交换接受时任何一边不在就 `409` 并置 `void`。同一挂单两个买家只能成交一次。每天领取 `daily-task` 奖励时多给一张券。

## 显示规则

工具或技能成功调用时可播一段当前噜噜已解锁的变身。待机、干活、等你回答三段由代码固定，不占规则表；规则只存用户自己加的条目，同一用户同一触发一条，最多 20 条。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/display-rules` | 自己的规则，加可绑工具、技能和变身选项（`needDrink` 表示要先喝药水） |
| `POST` | `/api/display-rules` | `{triggerKind: tool\|skill, triggerKey, transformId}` |
| `PATCH` | `/api/display-rules/:id` | `{transformId?, enabled?}`；只改 `enabled` 时不校验已失效的变身 |
| `DELETE` | `/api/display-rules/:id` | 删除自己的规则 |

错误码：`limit_exceeded`（20 条上限）、`conflict`（同一触发已有规则）、`not_ready`（药水没喝或变身还在生成）、`forbidden`（当前噜噜没解锁）、`not_found`（变身不存在）、`invalid_input`（不是变身或参数为空）。规则目标失效时列表里的 `unavailableReason` 写明原因，规则仍可关掉或重绑。

## 语音输入

输入框旁的麦克风只在 `GET /api/config` 的 `voice.enabled` 为真时出现；它来自可选的 DeepSeek key（`DEEPSEEK_API_KEY` 或 `DEEPSEEK_KEY_FILE`，默认 `secrets/deepseek.key`），没配就没有这个能力。服务端只接受 16 位 PCM WAV 或 Ogg Opus，单段最多 240 秒、8 MiB；超过 120 秒在服务端切成带 2 秒重叠的片，逐片识别后拼起来。音频识别完即丢。

| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/api/voice/transcribe` | multipart 字段 `file`、`scene`；SSE：`raw`（识别稿，已按高把握词表换字）、`delta`（润色累计稿）、`done`（`{raw, polished, polishedOk}`）、`error`（`{status, code, message}`）。守卫拒收时 `polishedOk=false`，`polished` 就是 `raw` |
| `POST` | `/api/voice/live` | 边说边出字用；multipart 字段 `file`，正常 1.5–2 秒一片、带约 0.3 秒重叠，单片最多 10 秒、1 MiB；返回 `{text}`。每人同时最多 2 片在跑，超了 429 `voice_live_busy`；每小时另有 `VOICE_LIVE_PER_HOUR`（默认 2400）片的上限，超了 `voice_live_limited` |
| `POST` | `/api/voice/edit` | multipart 字段 `file`、`selected`、`before`、`after`、`scene`；返回 `{action: replace\|unchanged, text}` |

`scene` 取 `main_chat`、`group_chat`、`dm`、`side_chat`、`wechat`（缺省 `main_chat`），对应润色场合规则。个人常用词在 `PATCH /api/profile` 的 `voiceGlossary` 里，一行一个，`词 = 别字1 别字2`；共享词表内置在代码里。识别后先按拼音换掉高把握同音字、把中把握的作为候选交给润色模型，润色后再把词表里的写法锁回去。

浏览器传 WAV，微信语音（AMR/SILK v3）在后端解码成 16 kHz WAV 后走同一条管线；微信自带的转写文字只补润色（`scene=wechat`）。每人每小时 60 次；错误码有 `voice_disabled`、`invalid_audio`、`audio_too_long`、`audio_too_large`、`voice_rate_limited`、`asr_not_open`、`asr_busy`、`asr_timeout`、`asr_failed`、`voice_decode_failed`、`edit_too_short`、`edit_heard_nothing`、`voice_live_busy`、`voice_live_limited`。用量记进 `model_usage` 的 `voice` 用途（`audio_seconds` 和润色/改写 token），`billed = 0` 不扣点。

## 好友与群聊（信任设置）

信任是每人各自对某个好友或某个群的设置，默认 `false`，互不影响。信任后本人的噜噜在这些对话里回话前跳过入口检查；出口仍拦手机号、密钥、证件号，替主人答应或拍板仍先问主人。开启或关闭都只改本人那一行，不发群通知。

`GET /api/contacts`、`GET /api/contacts/search`、`GET /api/contacts/:userId/card`、`GET /api/dms/:taskId`、`GET /api/groups`、`GET /api/groups/:id` 的对应对象新增 `trusted: boolean`；群视图里只代表当前查看者自己的设置。`GET /api/groups` 的每个已加入群还带 `mentionId: string | null`：未读消息里最早一条 @ 我的消息 id，读过后变回 null，群列表靠它显示“有人 @ 我”。

| 方法 | 路径 | 说明 |
|---|---|---|
| `PATCH` | `/api/contacts/:userId` | `{starred?, trusted?}`，至少一项；非好友 `404`。返回 `{starred, trusted}` |
| `PUT` | `/api/groups/:id/trust` | `{trusted: boolean}`。非成员 `404`；受邀未加入 `403 join_required`。返回 `{trusted}` |

## 站内动作与提案卡

接口用 `fastify-type-provider-zod` 在路由上声明参数和请求体；校验失败统一 `400 invalid_input`（`message` 是“输入不对”，字段细节在 `details`）。标了 `x-cost-credits` 的接口会花点数。`GET /api/site-actions/openapi.json` 只输出标了「站内动作」的接口，OpenAPI 3.1，伴有人话 summary 和费用。

噜噜用 `site_propose` 把动作（方法、路径、参数、请求体、费用）冻结进卡片，用户确认前不执行、不扣点。卡片十分钟过期；同一次确认只执行一次。执行中重复点确认返回 `409 conflict`，已完成再点返回 200 和最新卡。下游业务 4xx 时卡片落 `failed`，接口本身回 200，响应 `body` 是下游错误。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/tasks/:id/cards` | 列出这张对话的卡片，含过期状态 |
| `POST` | `/api/cards/:id/approve` | 本人确认；服务端重新核对本人、未过期、未处理过后按冻结参数执行，成功返回执行结果 |
| `GET` | `/api/cards/:id` | 直接返回 CardView；不是本人的卡 404；读到过期会落 `expired` 并发事件 |
| `POST` | `/api/cards/:id/reject` | 本人拒绝，不执行；返回 `{card, body: null}` |

卡片结构在 `@cellar/shared` 的 `CardView`/`SiteActionCard`；错误码 `expired`、`not_found`。

事件：出卡写一条 `message.bubble`，`type: 'card'`，`messageId` 是卡 id，载荷 `cardView`；外部对话发起的卡写到主人主对话的新轮并带 `source`。状态每次变化写 `card.updated`，载荷 `{taskId, cardId, card}`，只进卡主人的任务日志。批准/拒绝成功都返回 `{card, body}`，`card` 是最新状态；`409` 表示已处理或已过期。
