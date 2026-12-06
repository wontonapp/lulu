# Atelier

给内网同事用的类 Manus Agent：浏览器里下任务，Agent 自己计划、调工具、跑沙箱、交付产物；执行环境与存储分离，浏览器关掉任务继续跑。

产品名是「噜噜」（英文 Lulu）；代码里的 zing 标识符照旧。

仓库：<https://github.com/wontonapp/lulu>

**演示账号：`demo-zhang`（显示名“演示-张（示例）”），密码在 `secrets/accounts.txt`。** `demo-li` / `demo-wang` 是给测试用的示例同事。

这里是部署和运维入口。产品说明见 `docs/ARCH.md`。

## 主机要求

- Linux，Docker 24+，已配 `runsc`（gVisor，L1）和 `kata-runtime`（Kata，L2）两个 Docker runtime；`docker info` 的 Runtimes 里能看到它们。
- Node 22.18+（用 `corepack npm`，不装全局 npm）。
- 宿主：一台 Linux 盒子，根盘 xfs（任务快照用 `cp --reflink=always`）。下文 `<盒子 IP>` 指它的内网地址。
- 默认只本地：内网 http 打开 3020（`http://<盒子 IP>:3020`、`http://atelier.local:3020`），不连中转、不续证书，CSP 和预览来源里没有公网域名。要接公网就把 `deploy/public-mode.conf` 的 `PUBLIC_ENABLED` 改成 1，步骤见 `deploy/README.md`；外网经主人的服务器中转（盒子跑 frpc）。打开页面要登录，注册任何来源都能做。
- 内存 ≥ 32 GB；`scripts/up.sh` 不管系统配置，Docker/运行时/防火墙要事先装好。

端口：80 跳转（只本地跳 3020，带公网跳 https）、443 名称入口、3020 http 入口、3021 API 开发实例、3022 sandboxd、3023 SearXNG（只回环）、3024 预览网关（只回环 + 3025 https）、3026 生产 API（只回环）、127.0.0.1:3080 与 127.0.0.1:3443 中转监听（只给 frpc），19410/19411 预留，21800–22599 沙箱映射。

容器、网络、镜像都以 `demo-atelier-` 开头。


## 公网

由 `deploy/public-mode.conf` 控制，默认关。关着时 frpc 和证书续期定时器都不启用，证书状态在管理员页如实显示“未开公网”。打开后外网走主人的服务器中转（frps），盒子侧 frpc 用户服务在 `deploy/frp/`；凭据放 `ATELIER_FRP_ENV`（600），文件不在时服务保持不启动。来路由 nginx 覆盖写头，API 把访客 IP 等于盒子出口 IP 的判成 `office`。整条链路可以本机模拟，见 `deploy/README.md`。

## 一条命令

部署前先把 `deploy/local.env.example` 复制成 `deploy/local.env` 并填好：域名、内网地址、模型网关、生成后端和外部目录都从这一份读，缺了 `up.sh` 会报缺哪一项并退出。

```bash
./scripts/up.sh      # 生成 secrets、构建、起 SearXNG/网关/API/入口；幂等
./scripts/status.sh  # 健康、单元、容器、内存
./scripts/down.sh    # 停服务，保留 data/ 和 secrets/
```

`up.sh` 会：

1. 在 `secrets/` 生成随机会话密钥、预览密钥、API key、sandboxd key（与 `EXEC_TOKEN` 同一个文件）、管理员和两个示例账号密码（600，gitignored），写出 `secrets/accounts.txt`；
2. `corepack npm` 构建 shared、storage、api、sandboxd、web；`docker build` 沙箱镜像；
3. 起 `demo-atelier-searxng`（回环 3023，JSON）和 `demo-atelier-edge`（nginx，80/443/3020/3025，静态 SPA + `/api` 反代，SSE 不缓冲；没有证书会先生成 7 天自签占位，见“证书”）；
4. 部署前给 API 发 SIGTERM：不再接新任务（新提交的留在队列），等正在跑的任务做完才退出，最多等 `DRAIN_TIMEOUT_MS`（默认 10 分钟），超时才强停；重启后排队任务自动开始，被强停的任务自动接着做一次；写 `~/.config/systemd/user/demo-atelier-{api,preview,sandboxd}.service` 和每日续期定时器并拉起（用户单元，linger 已开，不需要 sudo）；
5. 等健康后跑 `scripts/seed.mjs`：管理员 `admin`、示例账号 `demo-li`/`demo-wang`、共享空间 `team-docs-example`（“团队资料（示例）”，三份自己写的示例文件）。

账号：打开页面要登录；注册完全开放，用户名 + 密码，不区分大小写，不要邮箱手机号，外网也能注册。陌生人注册后靠管理后台停用处理。`secrets/accounts.txt`（`username  displayName  password  role`）是种子和示例账号，密码随机生成，不是主人的任何真实密码。认证用 Better Auth（MIT，username 插件）。

## 加用户

同事自己在登录页点“注册一个”就行，只要用户名和密码。也可以走接口：

```bash
curl -s -H 'content-type: application/json' \
  -d '{"username":"zhang","displayName":"小张","password":"自己定"}' \
  http://127.0.0.1:3020/api/auth/register
```

管理员在后台改角色（可以再指定管理员）和配额；种子账号仍由 `scripts/seed.mjs` 注册，重复运行会跳过已存在的。


## 证书

正式证书由 lego 走 DNSPod DNS-01 签发（只写 `_acme-challenge` TXT，不动别的记录）。凭据在 `ATELIER_DNS_ENV` 指的文件（600，两行 `TENCENTCLOUD_SECRET_ID`/`TENCENTCLOUD_SECRET_KEY`），只用 `--env-file` 交给容器。只本地模式（默认）不签也不续，:443/:3025 用自签占位；缺口在管理员页“公网证书”一栏写明。

```bash
scripts/tls-issue.sh staging   # 先验证整个流程
scripts/tls-issue.sh           # 签正式并装进 data/tls/
scripts/tls-dns.sh list        # 只读列区里的记录；add 才写主站和短名的 A 记录
```

续期：公网模式下用户定时器 `demo-atelier-acme-renew.timer` 每天 03:17 跑 `scripts/tls-renew.sh`（lego `run --renew-days 30`），成功才替换证书并 reload 入口，失败保留旧证书，缺凭据时日志写明确原因；只本地模式定时器不启用。lego 5 没有单独的 `renew` 和 `--dry-run`：手动跑一次脚本，未到期时会走完流程但不重签，等于 dry run。

## 资源上限

API（`data/run/api.env`，改完 `systemctl --user restart demo-atelier-api`）：

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `DEFAULT_TIMEZONE` | `Asia/Shanghai` | 用户没选时区时的平台默认（IANA 名称），任务提示和沙箱 `TZ` 都用它 |
| `MAX_CONCURRENT_TASKS` | 10 | 每用户并发任务 |
| `USER_MAX_CPU` / `USER_MAX_MEMORY_MB` | 4 / 4096 | 每用户沙箱上限 |
| `USER_STORAGE_QUOTA_BYTES` | 20 GiB | 每用户存储 |
| `TASK_MAX_MS` | 60 min | 单任务墙钟 |
| `DRAIN_TIMEOUT_MS` | 10 min | 部署等运行中任务收尾的最长时间，超时强停并在重启后自动接着做一次 |
| `WEBHOOK_ALLOWED_NETS` | 空 | 只给 Webhook 放行的内网地址（CIDR，逗号分隔，如 `192.168.0.0/16`）；回环和链路本地永远不放 |
| `FETCH_ALLOWED_NETS` | 空 | 给 `web.fetch` 额外放行的内网段（与 Webhook 名单独立）；回环、`0.0.0.0/8`、链路本地和 `fe80::/10` 永远不放 |
| `MAX_ACTIVE_SCHEDULES` | 10 | 每用户启用中的定时任务上限 |
| `MIN_SCHEDULE_INTERVAL_MINUTES` | 15 | 自定义 cron 的最短间隔 |
| `MAX_SCHEDULE_RUNS_PER_DAY` | 30 | 每用户每天由定时触发的任务上限，超了跳过本次并发站内通知 |

sandboxd（`data/run/sandboxd.env`）：

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `MAX_SANDBOXES` / `MAX_TOTAL_CPU` / `MAX_TOTAL_MEM_MB` | 12 / 16 / 32768 | 整机准入 |
| `MAX_USER_SANDBOXES` / `MAX_USER_CPU` / `MAX_USER_MEM_MB` | 10 / 4 / 4096 | 每用户 |
| `HOST_RESERVE_MEM_MB` / `HOST_MAX_LOAD_RATIO` | 4096 / 1.0×核数 | 宿主保留，超了排队 |

运行中扩缩：管理员页「沙箱」页签的调整按钮（`POST /api/admin/sandboxes/:sandboxId/resize`），页面会显示实时 CPU/内存曲线。空闲 1 分钟暂停、3 分钟销毁。

## 沙箱出网

沙箱容器在内部网络（`demo-atelier-sandbox-internal`，172.30.0.0/24，没有默认路由）里，唯一出口是 `demo-atelier-egress`（squid，沙箱侧 172.30.0.2:3128）。规则在 `deploy/egress/squid.conf`：只允许 80/443 和盒子自己的预览端口，拒绝回环、RFC1918、链路本地/元数据、CGNAT 和 `*.<自己的域名>`；盒子自己的地址单独放行，供 Agent 自检预览链接。`scripts/egress-probe.sh` 跑一遍接受和拒绝行为。

## 架构

```mermaid
flowchart LR
  U[同事浏览器] -->|3020| E[nginx 入口<br/>静态 dist + /api 反代]
  E --> A[API + Agent 循环<br/>127.0.0.1:3026]
  A --> D[(SQLite<br/>账号/任务/事件)]
  A --> S[sandboxd<br/>127.0.0.1:3022]
  S --> L0[L0 mirage 进程内]
  S --> L1[L1 gVisor runsc]
  S --> L2[L2 Kata + Chromium]
  L1 & L2 --> T[(data/storage<br/>用户家 / 任务区 / 共享区)]
  A --> X[SearXNG<br/>127.0.0.1:3023]
  A --> P[预览网关<br/>127.0.0.1:3024]
  T -.发布.- P
```

存储与执行分离：沙箱只是挂 `data/storage` 下的任务区，沙箱销毁不影响文件。预览网关只认 HMAC 签名链接（1 小时），任务产物先归档再对外。

## 第三方

- 界面图标：kubai-icons-react 0.21.1（MIT，© Kubai087 and the Kubai Icons contributors）。

## 已知限制

- 单机，没有横向扩展；事件日志和 SQLite 都是本进程/本机。
- 预览链接是路径 `<当前地址>/p/<taskId>/<grant>/…`（经入口反代到网关，grant 带任务、查看人、到期时间和联网白名单）。每个网页在不透明源沙箱里打开，拿不到站点 cookie；http 下前端改写成 :3027 独立源，https 下用 `https://<名字>:3025`。
- mirage 是 0.1.0 alpha，跑不通的命令由 sandboxd 升级到 L1。
- 证书只在 `data/tls/`，不在 git；续期由用户定时器 `demo-atelier-acme-renew.timer` 每天跑一次。凭据是主人放在 `ATELIER_DNS_ENV` 指的文件 的 DNSPod 子账号。
- SearXNG 只有 bing、360search 两个通用引擎能稳定出结果（baidu/sogou 在本机被验证码/解析问题挡住，已关）。
- 网关配置了 `Content-Security-Policy: frame-ancestors`，只让入口（3020）的来源内嵌；https 页面嵌的是 `https://<名字>:3025` 的预览，和主站不同源。沙箱内通过 `/etc/hosts` 把本任务预览主机名指到网桥网关，Agent 可以自检。

- `e2e/` 里的五个场景是真跑任务，单个 1–8 分钟；截图在 `e2e/shots/`（不进 git）。

Webhook 目标每次发送前都会重新解析；回环、私有、链路本地、组播和保留地址默认拒绝。发送不跟随重定向，5 秒超时，响应体不落库。管理员用 `WEBHOOK_ALLOWED_NETS` 放行指定的内网段（改完 `systemctl --user restart demo-atelier-api`）。
