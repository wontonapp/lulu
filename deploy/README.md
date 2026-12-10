# deploy/

Atelier 的部署物料。起停看根目录 `README.md` 和 `scripts/up.sh`。

## 模型思考档

主对话和铸造智能体默认 `MODEL_REASONING=max`（最高），输出上限默认同步抬到 24,576（`MODEL_MAX_OUTPUT_TOKENS`），给思考留余量；环境变量可覆盖为 `max`/`high`/`low`/`none`。启动日志 `model reasoning` 记录实际生效档位。安全检查、输入建议、看图、语音润色、连接器发现和忙时快回固定低档，不受这个变量影响。

## 站点值放在哪

真实域名、内网地址、模型网关、生成后端、外部目录都放在 `deploy/local.env`：它不入库，`deploy/local.env.example` 是带说明的样板。`scripts/up.sh`、`scripts/instance.sh`、证书脚本和 egress 探针缺这一份时会报缺哪个文件并退出，不会拿示例值顶上。

平台素材目录同级必须有 `ui/`，放设计页两块入口用的 `mint-entry-character.mp4`、`mint-entry-transform.mp4` 和对应 `-poster.png`。`up.sh` 和角色、药水一起镜像它；文件缺一个就报出绝对路径并中止部署，因为缺了入口方块会整块变黑，不能当可选装饰继续上线。素材源路径固定从 `ATELIER_DEFAULTS_DIR` 的上一级推 `ui/`，不另设重复变量。

`deploy/template/` 是带占位符的源文件，`scripts/render-deploy.mjs` 用 `local.env` 渲染到 `data/deploy/`，`up.sh` 给 nginx、squid 和 frpc 挂的是渲染后的副本。仓库里 `deploy/edge/`、`deploy/preview-sources.json`、`deploy/egress/squid.conf`、`deploy/frp/frpc.toml`、`deploy/systemd/*.service` 是用 `local.env.example` 渲染出来的示例，给测试和刚 clone 的人看；改了模板要重新渲染，`node scripts/render-deploy.mjs check` 会查两边是否一致。

| 路径 | 角色 |
| --- | --- |
| `local.env.example` | 全部站点值的样板；复制成 `local.env`（600）再填 |
| `template/` | 上面那批文件的模板，生产渲染用 |
| `edge/nginx.conf`、`edge/locations.conf` | 入口：80 跳转（目标按模式生成）、443 名称入口（主站名和短名，证书读 `data/tls/`）、3020 http、3025/3027 预览独立源，以及本机 3080/3443/3444（frp 中转）、3040/3041（Tailscale Funnel）；静态 `apps/web/dist`、`/api` 反代、SSE 不缓冲 |
| `searxng/settings.yml` | 3023 元搜索，JSON 输出，只放实测能出结果的引擎 |
| `gotenberg`（`up.sh` 起） | Office/PDF 转换，容器内跑官方 LibreOffice，只挂在内部网络 `demo-atelier-office-internal`（10.203.0.2，无外网/内网/元数据），API 经宿主这一侧的桥接地址访问 `http://10.203.0.2:3000`；限 256 进程、2 CPU、2 GB，Chromium 路由关闭；sandboxd 和沙箱镜像不再装 LibreOffice |
| `preview-gate.mjs` | 3024 预览网关：路径 grant（1 小时 TTL）、每页不透明源、CSP 白名单、归档目录与上游映射，只 GET/HEAD |
| `preview-sources.json` | 主站每个入口对应的预览源；标 `"public": true` 的只在带公网时生效。主 CSP 的 `frame-src`、网关的 `frame-ancestors` 和 API 拼链接都从这一份生成 |
| `seed/shared/` | 示例共享区的三份文件 |
| `systemd/demo-atelier-backup.*`、`systemd/demo-atelier-alert.*` | 每日备份和 5 分钟巡检单元；Atelier 的其它单元由 `scripts/up.sh` 生成到 `~/.config/systemd/user/`，其中 `demo-atelier-lan-dns` 由 `scripts/lan-dns-setup.sh` 单写，DNSPod 密钥只经它自己的 EnvironmentFile 进入 |

`local.env` 里的名字必须互相一致：`ATELIER_DOMAIN` 是父区，主站、预览、LAN 和 Funnel 的名字都由它派生或与它同区；换域名时主站名、短名、预览名、两个 LAN 名要一起改，再重跑 `up.sh`。

## 只本地 / 带公网

`deploy/local.env` 的 `PUBLIC_ENABLED` 是唯一开关，默认 0（只本地）：不连中转、不跑证书续期，CSP 和预览来源里没有公网域名，局域网 http 入口（`http://<盒子内网 IP>:3020`、`http://atelier.local:3020`）照常用；同名环境变量可临时覆盖一次。管理员页“公网证书”显示“未开公网”。公网开着但缺凭据或证书将过期时，页上写原因和剩余天数，续期任务也写明确原因，不再静默失败。接公网：

1. 证书二选一：
   - 静态证书（不跑 DNSPod 续期）：把 nginx 格式的 cert+key 路径写进 `ATELIER_PUBLIC_CERT` / `ATELIER_PUBLIC_CERT_KEY`。`up.sh` 按 600 装进 `data/tls`，管理页从到期前 30 天起提示手动换；静态模式不跑公网 DNS-01。
   - lego 自动续期：把 DNSPod 的 `TENCENTCLOUD_SECRET_ID` / `TENCENTCLOUD_SECRET_KEY` 放进 `ATELIER_DNS_ENV` 指的文件（默认 `$HOME/.config/atelier/tencentcloud-dns.env`，600）。
2. 在 `deploy/local.env` 写 `ATELIER_FRP_REMOTE_PORT`（主站，默认 8888）和 `ATELIER_FRP_PREVIEW_REMOTE_PORT`（预览，默认 8889），两个都由 frpc 和所有来源/CSP/跳转共用。`deploy/local.env` 写成 `PUBLIC_ENABLED=1`，跑 `scripts/up.sh`；它等 API 健康后启动隧道。
3. 自动续期模式先 `scripts/tls-issue.sh staging` 验流程，再 `scripts/tls-issue.sh` 签正式证书；静态证书跳过。
4. 放 `ATELIER_FRP_ENV`（样例 `frp/frp.env.example`），可选放 `ATELIER_FRP_CA`，再跑一次 `scripts/up.sh`。

## 预览网关

一个地址形状 `/p/<taskId>/<grant>/<path>`。grant 是 `exp . HMAC . 用户 id`（可再带一段签名过的联网来源），走路径，所以相对子资源自然带着它，不需要 cookie：

- 链接由 API 在确认“这个人能看这个任务”之后签发，HMAC 覆盖任务、用户、到期时间和联网来源；访问权不即时复查，失去权限后最多还能看 1 小时；
- 换 task、换用户、改来源、过期都是 403；不下发任何 cookie；
- 预览永远和主站不同源：http 走独立端口 :3027，https 走独立端口（公网 8889、局域网 3025），再配合 `frame-ancestors`（`GATE_FRAME_ANCESTORS`）。只本地时这条 https 路径要等公网证书有效；局域网入口走 :3027。

每个能跑脚本的响应（HTML、XHTML、SVG、XML）带 `sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads` 的 CSP，不含 `allow-same-origin`：每个网页是不透明源，拿不到网关的 cookie、localStorage 也不和别的网页共用。HTML 注入内存版 localStorage/sessionStorage 垫片（刷新即清）、点选脚本和 `deploy/claude/claude.js` 的 `window.claude` 运行时。页面上传的素材在 `/_blob/<id>` 出，按内容寻址存在 `artifacts/blobs/`。联网只放 `deploy/preview-cdn.mjs` 里的 CDN，外加 grant 里签名过的来源（进 `connect-src`）。其余类型、错误页和跳转也带同一个不含 `allow-same-origin` 的 `sandbox`，全部响应带 `nosniff` 和 `no-referrer`。

3020/443 上的 `/p/` 已停（404）；签发端口写在 `preview-sources.json` 的预览源里，API 直接按入口查表。

`GATE_PATH_HOSTS` 列出允许路径模式的 Host，`GATE_FRAME_ANCESTORS` 是 `frame-ancestors` 白名单；两者和主站 CSP 的 `frame-src` 都由 `scripts/preview-sources.sh` 从 `data/deploy/preview-sources.json` 生成，`scripts/up.sh` 写进 `data/run/preview.env`、`data/run/preview-csp.conf`。加一个入口只改模板那一份。

已知风险与对策：

- 网页是不透明源，不会再和主站抢同名 cookie：API 的同名 cookie 冲突清理只对旧书签有用。
- 网页可以用自己的 iframe 跳到外部地址或开弹窗，把数据带在网址里；CSP 的 `connect-src` 只能管 `fetch`/XHR。
- `:3025` 只服务预览主机名（预览名和它的 LAN 名），主站主机名打过去返回 421，防止脚本跑在和主站同主机（只差端口）的源上。
- 主站响应带 CSP（`frame-ancestors 'self'`、`frame-src` 只放预览入口、`img-src blob:` 给页图）和 `X-Frame-Options: SAMEORIGIN`，主站不能被别的页面框住。

签名密钥 `secrets/preview.key`；映射 `data/previews.json`，值为 `archive:<目录>` 或 `host:port`。自测：

```bash
node e2e/gate-selftest.mjs
```

响应带 `Content-Security-Policy: frame-ancestors` 只放入口来源（`GATE_FRAME_ANCESTORS`）；`X-Preview-Via` 记录判定（grant/forged/expired/disk/upstream…）。

## 对外地址

`APP_PUBLIC_ORIGIN` 是发给站外读者的主站地址，用在微信链接、站内通知和登录基址。它必须是公网可访问的 https 地址；用内网、本机或空值时，带相对链接的消息发往微信会直接报 `public_origin`，不会假装发出。

```dotenv
APP_PUBLIC_ORIGIN=https://app.example.com
PREVIEW_PUBLIC_ORIGIN=https://preview.example.com
```

`scripts/up.sh` 在 `PUBLIC_ENABLED=1` 时把 `public_origins` 算出的公网主站和预览地址写进 `api.env`，显式给出的 `APP_PUBLIC_ORIGIN` 优先；只在本地时不写主站地址（显式给了才写），预览写成 `http://<本机内网 IP>:3027`。

`PREVIEW_PUBLIC_ORIGIN` 只表示预览隔离页的地址，不参与外发链接，也不进主站 CSRF/WS 白名单。

## 会话 cookie 与来源校验

- https 下会话 cookie 叫 `__Host-atelier.session_token`（Better Auth 的 `advanced.cookies` 改名字并强制 Secure，`useSecureCookies:false` 避免再加 `__Secure-` 前缀），只认本主机；http/IP 用原来的不带前缀名字。服务端按协议只认对应的那一个，另一个一律不认。
- cookie 上不再有会话用的 `Domain`；主站和预览即使同主机换端口，端口也不隔离 cookie。预览监听转发前把 `Cookie` 清空，并隐藏上游的 `Set-Cookie` / `X-Preview-Cookie`；网关也过滤这两个头、覆盖安全头。预览页所有响应都带 CSP `sandbox`（不含 `allow-same-origin`），脚本连 `document.cookie` 都读不到。清理旧重复 cookie 时会带上 `COOKIE_DOMAIN`。
- 所有非 GET/HEAD/OPTIONS 的 `/api` 请求：有 `Sec-Fetch-Site` 时只放行 `same-origin`；没有就用 `Origin` 比对 `CSRF_ORIGINS`（默认只算主站来源），否则 403 `cross_site`。两个头都没有（curl、脚本）放行；`x-zing-direct` 票据请求是例外。
- 浏览器 WebSocket 升级要求 `Origin` 在主站来源（`APP_ORIGINS`，不含预览页）；A25 的直连票据例外。

## 证书

`scripts/tls-issue.sh [staging]`（固定 digest 的官方镜像）走 DNSPod DNS-01，一次性签主站名、短名和预览名；`scripts/tls-renew.sh` 由用户定时器每天跑。凭据只经 `--env-file` 从 `ATELIER_DNS_ENV` 传入，证书与 lego 状态在 `data/` 下。

## 公网中转

外网经主人的服务器（frps）转到盒子（frpc）。开两条 TCP 穿透：主站和预览各一个远程端口，TLS 都在盒子 edge 终止。主站在 `:3443` 按 SNI 分名字；预览在专用的 `:3444`，同名不同端口，所以不靠 SNI 区分。

- 盒子侧 frpc 在 `deploy/frp/`，`frp.env.example` 是凭据样例；真文件在 `ATELIER_FRP_ENV`（600），只用 `--env-file` 传入。两个 `ATELIER_FRP_*PORT` 直接渲染进 frpc，`frp.env` 里不用再写端口。
- `ATELIER_FRP_CA` 可选：文件在且 `FRP_CA=1` 时校验 frps 证书链；不配时仍走 TLS 加密，但 frp 跳过证书校验（兼容 frps 默认自签证书）。`FRP_SERVER_NAME` 只在需要指定证书名时写。
- 预览和主站可以用同一个主机名、不同端口（`ATELIER_PREVIEW_HOST` 相同）；端口不隔离 cookie，隔开由上面的删/隐藏 cookie 和沙箱负责。
- edge 的三个中转监听只听本机：`127.0.0.1:3080`（http，PROXY protocol：301 到 https，单 TCP 模式下 frpc 暂不代理）、`127.0.0.1:3443`（主站 https，PROXY protocol + SNI）和 `127.0.0.1:3444`（预览 https，PROXY protocol）。都只用 `set_real_ip_from 127.0.0.1` + `real_ip_header proxy_protocol` 取真实 IP。
- 来路头：nginx 对每个监听覆盖写 `X-Zing-Source`——内网监听写 `lan`，中转监听写 `relay`。API 在 `relay` 下把访客 IP 等于盒子出口 IP 的请求判成 `office`，其余 `public`；出口 IP 未知一律按 `public`。
- 出口 IP 由 API 每 5 分钟经中转请求 `PUBLIC_ECHO_URL` 学到（frpc 启动后由单元 `ExecStartPost` 立刻触发一次）；端点只回显 `$remote_addr`。healthz 的 `egressIp`、管理页“出口 IP”如实显示未知或具体值。只本地时不探测，显示未知。
- 规则：打开页面必须登录，注册任何来源都能做（外网也行）。登录另有按账号的连续失败锁（5 次 / 一分钟），因为中转方案二看不到真实 IP。
- 本机模拟整条链路（测试 frps + 测试 edge + 测试 API，生产端口不动）：

```bash
e2e/relay-sim.sh up
e2e/relay-sim.sh source 127.0.0.2   # 让中转看到的来源变成别人的 IP（public）
e2e/relay-sim.sh down
```

模拟用仓库里的示例名字和 `e2e/relay-sim.sh` 自己的端口：18080 测试 http 跳转、18443 测试内网 https、18020 测试 http 入口、17080/17443 是测试中转的 http/https。

## Funnel 入口

两个 Tailscale 节点：`ATELIER_FUNNEL_APP_HOST` 是主站（443 → `127.0.0.1:3040`），`ATELIER_FUNNEL_PREVIEW_HOST` 是预览（443 → `127.0.0.1:3041`）。请求由本机 tailscaled 转接，nginx 看到的来源全是 `127.0.0.1`，所以两个入口都只听本机，局域网连不上。

- tailscaled 会给请求带上 `X-Forwarded-For`（访客地址）、`X-Forwarded-Proto: https`、`X-Forwarded-Host`，并覆盖客户端伪造的同名头；nginx 用 `set_real_ip_from 127.0.0.1` + `real_ip_header X-Forwarded-For` 还原访客 IP，连接配额、请求速率和登录失败锁才按人算，而不是所有人共用一份。
- 来源按中转处理（`X-Zing-Source: relay`）：访客 IP 等于盒子出口 IP 时是 `office`，其余 `public`；注册和登录都一样处理，不按来源拦。
- 对外是 https，转发给 API 的 `X-Forwarded-Proto` 固定写 `https`，会话 cookie 因此是 `__Host-` + Secure。预览在另一个主机名上，主站 cookie 不会带进预览。
- 预览地址是另一个节点、不带端口。主机名只写在模板的 funnel 条目里：`scripts/preview-sources.sh funnel` 从那里取值，`up.sh` 生成 `data/run/funnel-preview.conf` 给 nginx 的 `$zing_preview`；CSP、网关白名单和 API 拼链接也都从同一份生成。

在对应节点上各跑一条：

```bash
tailscale funnel --bg --https=443 http://127.0.0.1:3040   # 主站
tailscale funnel --bg --https=443 http://127.0.0.1:3041   # 预览
```

## 停用验收测试号

测试号用 `<线名>-check-` 或 `<线名>-test-` 前缀，验完用管理员 API 停用；停用会同时清会话、断流、暂停定时任务并走 cobuild 的封禁副作用：

```bash
scripts/disable-test-users.sh r73-check- --dry-run   # 只列启用中的 member
scripts/disable-test-users.sh r73-check-             # 真停用
```

前缀必须按上面的形状；只停 `role=member`，一次超过 20 个会拒绝。脚本默认请求 `http://127.0.0.1:3026`，从 `secrets/api.key` 读 ops key 放进 `x-api-key`，不打印、不落盘；`ATELIER_API_BASE` 和 `ATELIER_API_KEY_FILE` 可指到临时实例。行为测试会自己起临时实例：`scripts/disable-test-users.test.sh`。

## 备份和巡检

两个用户定时器。`up.sh` 会把单元渲染到 `data/deploy/systemd/`，装一次（不需要 sudo）：

```bash
cp data/deploy/systemd/demo-atelier-backup.* data/deploy/systemd/demo-atelier-alert.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now demo-atelier-backup.timer demo-atelier-alert.timer
```

- `scripts/backup.sh` 每天 04:11 用 `sqlite3 .backup` 拷库、跑 `integrity_check`，带上 `secrets/` 和 `data/` 里除媒体以外的小文件；媒体只写清单和总大小。备份在 `ATELIER_BACKUP_DIR`（默认 `$HOME/atelier/backups/demo-atelier`），保留 7 份。
- `scripts/alert-check.sh` 每 5 分钟查一次 `/healthz` 和磁盘余量（少于 100 G 告警，`DISK_MIN_FREE_GB` 可改），异常写 `ATELIER_ALERT_FILE`（默认 `$HOME/atelier/alerts/demo-atelier.txt`），恢复后删掉。不接外部服务。

## 公开前检查

`scripts/leak-check.sh` 只打印命中的文件名和行号，只拦密钥、令牌、密码、个人身份信息和误提交的 `secrets/` 文件；真实域名、主机名、内网地址和截图不拦。运维敏感词用可选 `--words` 补（一行一个正则，词表不入库）：

```bash
scripts/leak-check.sh tree [--words <词表>]
scripts/leak-check.sh diff <基线>..HEAD [--words <词表>]
scripts/leak-check.sh commits <基线>..HEAD [--words <词表>]
```

三种模式都要 0 命中；规则和脚本自己的测试在 `scripts/leak-check.test.sh`。

## 回滚

直接 `git checkout` 回旧版本再跑旧 `up.sh` 之前，先跑一次当前版本的 `scripts/down.sh`：它会停用并删掉本版新增的 `demo-atelier-lan-dns.service` 和 `demo-atelier-gotenberg` / `demo-atelier-office-internal`。不先 down，旧脚本不认识它们，`lan-dns` 会每 5 秒重启刷日志，Gotenberg 和内部网络也会留着。
