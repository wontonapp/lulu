# 连接器：国内办公平台怎么接

测试依赖 `spdx-license-list@6.12.0`（CC0-1.0，devDependency）提供完整许可证正文，只在测试里用。

每个平台先查两件事：用户要自己去平台上建什么、填什么；用哪个官方 MCP 或 CLI，许可证是什么。查不清的写“未核实”，目录里不假装可用。

## 飞书

- 用户做：开放平台建一个自建应用，拿 App ID / App Secret，在应用里开通需要的权限（通讯录、消息、文档、表格按需）。
- 接入：官方 `larksuite/lark-openapi-mcp`，npm 包 `@larksuiteoapi/lark-mcp`，stdio，参数 `mcp -a <app_id> -s <app_secret>`。许可证 MIT（仓库 LICENSE）。
- 版本：`0.5.1`，装时锁死。运行在用户沙箱，单独 uid，令牌只在进程环境/参数里。
- 说明：以应用身份调用，范围就是应用开通的权限。用户身份（OAuth）要回调地址，一期不做。

## 钉钉

- 用户做：开放平台建企业内部应用，在“凭证与基础信息”拿 Client ID / Client Secret，按用的模块开权限点。
- 接入：官方 `open-dingtalk/dingtalk-mcp`，npm 包 `dingtalk-mcp`，stdio，环境变量 `DINGTALK_Client_ID` / `DINGTALK_Client_Secret`，`ACTIVE_PROFILES=ALL` 打开全部模块。许可证 MIT（仓库）。
- 版本：`1.1.21`，装时锁死。
- 说明：钉钉也有官方远程 MCP 服务（open.dingtalk.com 的 MCP 服务接入文档）；一期先用官方 stdio 包，免去为用户申请客户端 ID 的环节。

## 企业微信

- 用户做：企业微信管理后台建智能机器人，拿 Bot ID / Secret（帮助文档 doc_id=21677）。
- 接入：官方 `WecomTeam/wecom-cli`（MIT），技能仓库里自带 15 个 `skills/`；安装时锁提交号 `078e7e10c2c815734892d60b915f155d39e6687b`，同时装官方 npm CLI `@wecom/cli@1.3.4`（MIT）。
- CLI 是命令行不是 MCP：技能正文说明怎么调，脚本在沙箱里跑。
- 授权：走 `auth init --manual` 的 pty，Bot ID 和 Secret 从 stdin 送进去，不在 argv 里；Secret 只在这个连接器进程（uid 10002）的环境和管道里，Agent 的 uid `ps` 看不到、`/proc/<pid>/environ` 也拒绝。CLI 把凭据加密写在 0600 文件里，`auth show` 不打印密钥。

## 百度网盘

- 用户做：不用建应用。打开百度网盘官方授权链接、登录授权，从地址栏取 `access_token`（30 天）。
- 接入：百度官方远程 MCP，SSE 地址 `https://mcp-pan.baidu.com/sse`，请求头 `Authorization: Bearer <token>`。由 API 代连。
- 许可证：客户端是官方托管服务，许可证**未核实**；工具说明见 pan.baidu.com/union/doc/mcp-server。
- 说明：令牌代表整个网盘授权，过期要重新授权再改令牌。

## 邮箱（IMAP/SMTP）

- 用户做：在邮箱服务商设置里开 IMAP/SMTP（国内服务商一般叫“客户端授权码”），填地址、端口、授权码。
- 接入：内置连接器，API 直接连。工具：列文件夹、列最近信件头、读一封、发一封。TLS 用 993/465 的隐式 TLS；STARTTLS（143/587）暂不支持，填 `secure=0` 走明文。
- 权限：整个邮箱的读写，告知页写明。授权码等同密码，只加密存服务器。

## 从 GitHub 装技能

噜噜不随带别人的技能，用户自己从 GitHub 装；对噜噜来说它和其他技能一样走预览、安装、开关。

- 入口：「连接」→「找更多」→ 粘贴地址，进 `/settings/connect/add`。
- 地址：`https://github.com/<人>/<仓库>`（仓库根）、`.../tree/<分支>/<目录>`、`.../blob/<分支>/<目录>/SKILL.md`、`raw.githubusercontent.com` 上的 `SKILL.md`；`git+` 地址照旧。
- 预览页照实列出名字、来源（用户填的地址）和许可；许可由后端从仓库的许可证文件和技能自述归成一句人话（如“MIT 许可”“非商业许可”“没写许可证”），多个技能用“、”连起来。装好后详情页同样显示来源和许可。
- 开关：每个技能自己有开关（装好的详情页，`PATCH /api/connectors/:id {enabled}`）；关掉后列表里显示已关闭。没装任何技能就等于全关，没有总开关。
- 非商业许可：`lieflat-less-ai-tone`（CC BY-NC 4.0）和 `writing-dna-skill`（PolyForm Noncommercial 1.0.0）不是商业许可，噜噜仓库不带它们的任何文件，需要的用户自己从 GitHub 装。`soul.skill` 是 MIT。

## 说话风格

用户可以在装好的技能上设一个“说话风格”。设定时只提炼措辞、语气和句式，去掉技能里的流程步骤；规则限 1500 字（约几百 token，稳定前缀不至于膨胀），作为稳定偏好放在“关于我”里，所有对话生效，任务卡产物不套。技能更新会重提炼，关掉或卸载立刻清掉；提炼失败保留失败类别，不沿用旧规则。配置和 SSE 见 `docs/api.md` 的“说话风格”。
