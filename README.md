# Atelier

给内网用的类 Manus Agent：浏览器里下任务，Agent 自己计划、调工具、跑沙箱、交付产物；执行环境与存储分离，浏览器关掉任务继续跑。

产品名是「噜噜」（英文 Lulu）；代码里的 zing 标识符照旧。

仓库：<https://github.com/wontonapp/lulu>

**演示账号：`demo-zhang`（显示名“演示-张（示例）”），密码在 `secrets/accounts.txt`。** `demo-li` / `demo-wang` 是给测试用的示例账号。

这里是部署和运维入口。产品说明见 `docs/ARCH.md`。

## 主机要求

- Linux，Docker 24+，已配 `runsc`（gVisor，L1）和 `kata-runtime`（Kata，L2）两个 Docker runtime；`docker info` 的 Runtimes 里能看到它们。
- Node 22.18+（用 `corepack npm`，不装全局 npm）。
- 宿主：一台 Linux 盒子，根盘 xfs（任务快照用 `cp --reflink=always`）。下文 `<盒子 IP>` 指它的内网地址。
- 默认只本地：内网 http 打开 3020（`http://<盒子 IP>:3020`、`http://atelier.local:3020`），不连中转、不续证书，CSP 和预览来源里没有公网域名。要接公网就把 `deploy/local.env` 的 `PUBLIC_ENABLED` 改成 1，步骤见 `deploy/README.md`；外网经主人的服务器中转（盒子跑 frpc）。打开页面要登录，注册任何来源都能做。
- 内存 ≥ 32 GB；`scripts/up.sh` 不管系统配置，Docker/运行时/防火墙要事先装好。

端口：80 跳转（只本地跳 3020，带公网跳 https）、443 名称入口、3020 http 入口、3021 API 开发实例、3022 sandboxd、3023 SearXNG（只回环）、3024 预览网关（只回环 + 3025 https）、3026 生产 API（只回环）、127.0.0.1:3080 与 127.0.0.1:3443 中转监听（只给 frpc），19410/19411 预留，21800–22599 沙箱映射。

容器、网络、镜像都以 `demo-atelier-` 开头。


## 公网

由 `deploy/local.env` 的 `PUBLIC_ENABLED` 控制，默认关；环境变量可临时覆盖。关着时 frpc 和证书续期定时器都不启用，证书状态在管理员页如实显示“未开公网”。打开后外网走主人的服务器中转（frps），盒子侧 frpc 用户服务在 `deploy/frp/`；凭据放 `ATELIER_FRP_ENV`（600），文件不在时服务保持不启动。来路由 nginx 覆盖写头，API 把访客 IP 等于盒子出口 IP 的判成 `office`。整条链路可以本机模拟，见 `deploy/README.md`。

## 一条命令

部署前先把 `deploy/local.env.example` 复制成 `deploy/local.env` 并填好：域名、内网地址、模型网关和生成后端都从这一份读，缺了 `up.sh` 会报缺哪一项并退出。模型默认是 `group/main`；角色和药水素材放在 checkout 之外（示例是 `~/atelier/defaults/`），部署时由 `up.sh` 镜像进 `data/defaults/`。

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

自己在登录页点“注册一个”就行，只要用户名和密码。也可以走接口：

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
| `FETCH_ALLOWED_NETS` | 空 | 给 `web_fetch` 额外放行的内网段（与 Webhook 名单独立）；回环、`0.0.0.0/8`、链路本地和 `fe80::/10` 永远不放 |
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
  U[浏览器] -->|3020| E[nginx 入口<br/>静态 dist + /api 反代]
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

## 对上游的改动

引擎 `apps/web/public/star-pull/cc-engine.js` 原样未改。页面 `apps/web/public/star-pull/index.html` 从上游 `components/star-pull/` 复制后改过，改动集中在：

- 文件开头：three 和引擎换成同目录本地文件，去掉 jsdelivr、Google Fonts 和贴纸加载。
- 页面数据：不再自己抽奖，由父页传入服务器抽到的奖品和档位；加入父子页消息桥、结果动作和重复文案。
- 星星：5 档改 3 档，只随机闪、不按档位落定；结果出现前至少闪 1.3 秒。
- 球：下壳统一奶白；去掉贴纸和 GLB，奖品统一用平面定妆图。
- 开壳前：淡出、球色、压暗、星星和开壳前参数改为统一值，档位值到第一下爆闪光才切；这层数据在 `profiles.js`、`flash-values.js`。
- 界面：中文化、整屏结果卡、操作按钮和手机尺寸适配；深色静止态透明。
- 运行：父子页错误桥、档位校验和只供录屏的 `__starPullProbe`。

`profiles.js`、`result-copy.js`、`flash-values.js` 和对应的 `.d.ts` 是本仓库新写的，不在上游。音效相关代码保留在引擎里但页面没有调用。

## 第三方

- 界面图标：kubai-icons-react 0.21.1（MIT，© Kubai087 and the Kubai Icons contributors）。
- 平台 App 图标在 `apps/web/public/brand/`，只从厂商自有域名下载，未裁、未改色、未去字；仅等比缩放并转 PNG。2026-12-08 取用：
  - 微信：下载 <https://wechat.design/uploads/2d1475113740209da263f5adc89219af/%E5%BE%AE%E4%BF%A1%E6%89%8B%E6%9C%BA%E5%AE%A2%E6%88%B7%E7%AB%AF%E6%A0%87%E5%BF%97_V2.0_20200528_roadqian.zip?download> 内 `png/WeChat_App_Icon_200528.png`；原文件 sha256 `6237f76116817de7e33692e69304f538cd8ca06cf02f91ce924d30199c4c8665`，仓库文件 sha256 `7c8c052da367479537682f5459eb2843b71b725fa72934ecc4b964c1600d03a7`；处理：等比缩放到 256、转 PNG。
  - 飞书：下载 <https://www.feishu.cn/favicon.ico>；原文件 sha256 `69da9be6053530750202e4f674d621274bd86a9fc23f44a16c5e6c7aa56dfd9e`，仓库文件 sha256 `44fb3c3278075ea9708c57b4faf6531d73a662850d593396f642bbe6be7fa4a0`；处理：等比缩放到 256、转 PNG。
  - 钉钉：下载 <https://img.alicdn.com/imgextra/i3/O1CN017PqYP51OX3bSJGxQY_!!6000000001714-2-tps-200-200.png>（官网首页引用）；原文件 sha256 `b7f92837c74c0f88f717aca54dabcbde2ae7bf0f4ab0e34f6d5c6b7955b9249f`，仓库文件 sha256 `f115eac82c16498a14f84918565462845a9e154860f127065489fe5bc2430e0a`；处理：等比缩放到 256、转 PNG。
  - 百度网盘：下载 <https://pan.baidu.com/union/doc/_astro/baidu-netdisk-mark.BMiUdBUG.png>；原文件 sha256 `04d9c488511b96d7257fa7b7296a9245ef5987df0ae8ce539c79eca94896e6c1`，仓库文件 sha256 `aa722499cdab5eb10c474c6ad806ea3c8246139b171ce79a3a9bd6a41ae02bba`；处理：等比缩放宽 256、转 PNG。
  - 企业微信：下载 <https://work.weixin.qq.com/favicon.ico>；原文件 sha256 `b11c0e4016a8e04ee32a85a638e23126cd6434dd9e4dc6b762aca3a61951a9d0`，仓库文件 sha256 `2699a4e3e9784ad109ff7c2f8aeb5c70e1c516641bcb89f5d07c7012f16ef1b0`；处理：等比缩放到 256、转 PNG。
  - 以上商标归各自权利人，仅用于标明对应平台。
- 扭蛋机画面：capsule-club-ui（MIT，© 2026 Justin Fink (finktheartist)，<https://github.com/finktheartist/capsule-club-ui>，提交 `924d95f2fa16ba9b4589c4a2c5ea95ad08777357`）。`engine/cc-engine.js` 原样放在 `apps/web/public/star-pull/`，sha256 `94efcd4b49619fd1251dbce306d36c1ca4528701844d1ae29f75026adc3b6803`；MIT 全文在 `apps/web/public/star-pull/LICENSE`；页面从上游同名组件复制后改过，改动见“对上游的改动”。没有取音效和贴纸，它们的 `sfx`、贴纸加载也不在构建产物里。
- 扭蛋机 3D 渲染：three 0.170.0（MIT，© three.js authors），与上游 import map 同版本，`three.module.js` 抄自 npm `three@0.170.0` 的 `build/three.module.js`，原样放在 `apps/web/public/star-pull/`，sha256 `ce1fa418de16a19495a9f72495580e3015d7745c296d3ce0485897f902ddedfb`，MIT 全文在 `apps/web/public/star-pull/LICENSE-THREE`。只在扭蛋页按需加载，不进首屏。
- 微信 SILK 语音解码：silk-v3-decoder（MIT，© Karl Chen；SILK SDK 源码为 Skype BSD-3 式许可），源码和已编好的 x86-64 CLI 在 `apps/api/vendor/silk/`。
- 语音词表拼音匹配：pinyin-pro 3.29.5（MIT，© zh-lx）。
- OpenAPI 生成：`fastify-type-provider-zod` 7.0.0（MIT，© Turker Sengul）和 `@fastify/swagger` 9.9.6（MIT，© Fastify team）；类型包 `openapi-types` 12.1.3（MIT）。
- 润色稿简繁统一：opencc-js 1.4.2（MIT AND Apache-2.0，© nk2028）。
- 网页 SVG 清洗：DOMPurify 3.5（MPL-2.0 OR Apache-2.0）和 jsdom 27（MIT）。两者是 `@cellar/api` 的生产依赖，安装约 6.3 MB。
- 飞书长连接：官方 `@larksuiteoapi/node-sdk` 1.77.0（MIT，https://github.com/larksuite/node-sdk）。
- 企业微信长连接：官方 `@wecom/aibot-node-sdk` 1.0.7（MIT，`package.json` 声明，https://github.com/WecomTeam/aibot-node-sdk）。

## 已知限制

- 单机，没有横向扩展；事件日志和 SQLite 都是本进程/本机。
- 预览链接是路径 `<当前地址>/p/<taskId>/<grant>/…`（经入口反代到网关，grant 带任务、查看人、到期时间和联网白名单）。每个网页在不透明源沙箱里打开，拿不到站点 cookie；http 下前端改写成 :3027 独立源，https 下用 `https://<名字>:3025`。
- mirage 是 0.1.0 alpha，跑不通的命令由 sandboxd 升级到 L1。
- 证书只在 `data/tls/`，不在 git；续期由用户定时器 `demo-atelier-acme-renew.timer` 每天跑一次。凭据是主人放在 `ATELIER_DNS_ENV` 指的文件 的 DNSPod 子账号。
- SearXNG 只有 bing、360search 两个通用引擎能稳定出结果（baidu/sogou 在本机被验证码/解析问题挡住，已关）。
- 网关配置了 `Content-Security-Policy: frame-ancestors`，只让入口（3020）的来源内嵌；https 页面嵌的是 `https://<名字>:3025` 的预览，和主站不同源。沙箱内通过 `/etc/hosts` 把本任务预览主机名指到网桥网关，Agent 可以自检。

- `e2e/` 里的五个场景是真跑任务，单个 1–8 分钟；截图在 `e2e/shots/`（不进 git）。

Webhook 目标每次发送前都会重新解析；回环、私有、链路本地、组播和保留地址默认拒绝。发送不跟随重定向，5 秒超时，响应体不落库。管理员用 `WEBHOOK_ALLOWED_NETS` 放行指定的内网段（改完 `systemctl --user restart demo-atelier-api`）。

## 复审 1、2 改动

- 静态版抽完不锁死：静态路径不设 `playing`，揭晓延迟 1100ms 后出结果；药水机固定走静态版。`useSolid` 派生值替换了抽奖、结果窗和奖品柜里的 `solid`，药水机不会再双画柜子。
- PWA 导航不再拦截 `/star-pull/`；`pwa-paths` 有行为测试。
- 扣点后场景出错有出口：页面捕获异常、未处理 Promise 和两块 canvas 的上下文丢失，向父页发 `error`；父页收到 `error` 或 60 秒没有 `done` 就退回静态版并显示已有结果，加载定妆图 10 秒超时。消息桥测试覆盖报错、超时和正常结束。
- 5 档在爆闪时保留压缩姿态，不归位；1/3 档归位。不合法档位在 `__starPullPlay` 入口校验，复位 `busy` 并向父页发 `error`。
- 上游 MIT 全文和 three 的 MIT 全文分别在 `apps/web/public/star-pull/LICENSE`、`apps/web/public/star-pull/LICENSE-THREE`；`three.module.js` 来自 npm `three@0.170.0` 的 `build/three.module.js`。
- 蓄力段还会先出上游自带特效：3 档有紫色斜切弧和冲击帧，5 档有彩虹放射光和速度线（`rayIn`、`speedIn` 调用处）。这是上游行为，主人已看过样片；档位背景仍只在 `applyTierAtFlash` 切。
- `#dim` 的过渡计时器会被下一次切档和清场清掉；减动效模式进结果前也切一次档位背景。`__settleAt` 等游离全局已收进探针，父子消息校验 `source` 和同源。
- 结果卡的动作表单不再套第二层三按钮弹窗，关表单回到结果卡；卸载时清揭晓定时器；静态版的“画面没打开”只给非药水机。
- 前后截图：`before-*` 取自分支基点 `0d3e7b8ba` 的旧 3D 扭蛋机，和新版同样用 Chromium + SwiftShader，按 390 浅/深、1440 浅、普通/隐藏、idle/mid/result 对齐；软件渲染能打开旧场景，没有用静态版代替。`after-*` 是 HEAD 的新场景（SwiftShader），同名对齐；`static-*` 是 WebGL2 不可用时退回静态柜的对照；`prev-*` 是复审前一版的 Star Pull。隐藏款用龙宝定妆图。白闪取帧点和旧版对不上，帧对比只留 `frame-compare/compare-{old,new}-impact.png`。
- 测试删了恒真和钉 hex 的断言；补了静态连抽、场景重试、点数不足和消息桥的 `reset`/卸载/入队/异源。
- 没做：`starFlicker` 只剩测试在用，没有删；P2 的 `allow`/`allowTransparency`、英文 aria、`xrBtn` 死代码、`flicker.settle` 参数没清。
