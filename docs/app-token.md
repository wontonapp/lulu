# 官方应用的身份令牌

官方应用在噜噜里打开时，由噜噜外壳把一个短期令牌交给应用，用户不用再登录一次。应用自己部署在别的地址、脱离噜噜也能用；只有“从噜噜里打开”这一条路会拿到令牌。

## 登记与地址

这套接口先留着，等应用以插件形式接入时再登记；现在登记为空，外壳打开旧应用地址会显示“这个应用没有安装”。登记后，公钥集合和令牌都由噜噜签发：

- 签发：`POST https://lulu.example.com/api/auth/app-token`
- 公钥：`GET https://lulu.example.com/.well-known/jwks.json`

令牌的 `aud` 必须是这个应用的 id；拿一个应用的令牌去另一个应用验不过，没有登记的 id 会返回 400 `unknown_audience`。

## 令牌

请求体（外壳已经带好，应用通常不用自己调）：

```json
{ "audience": "gen-studio", "theme": "dark", "locale": "zh-CN" }
```

需要已登录的浏览器会话。响应：

```json
{ "token": "<JWT>", "expiresAt": "2026-12-07T10:20:30.000Z", "audience": "gen-studio" }
```

JWT 用 Ed25519（`EdDSA`）签名，10 分钟过期，只带这些声明：

| 声明 | 含义 |
|---|---|
| `iss` | 固定为 `lulu` |
| `aud` | 应用 id |
| `sub` | 用户 id，稳定不变 |
| `name` | 显示名 |
| `picture` | 头像路径，没有时省略；相对地址按 `LULU_URL` 解析 |
| `locale` | 界面语言，如 `zh-CN` |
| `theme` | 当前主题：`light` 或 `dark` |
| `iat`、`exp`、`jti` | 签发时间、过期时间、令牌 id |

用户 id、显示名和头像以令牌为准；应用不要拿它们去改本地账号，只用来显示和关联噜噜用户。

## 校验

1. 从 `/.well-known/jwks.json` 取公钥集合，按令牌头的 `kid` 选 key。缓存至少 5 分钟；遇到不认识的 `kid` 重新取一次（轮换时新旧 key 会同时公开 2 天）。端点带 `Access-Control-Allow-Origin: *`，纯前端也能直接取。
2. 用 `Ed25519` 验签，算法固定，拒绝 `alg: none` 和别的算法。
3. 检查 `iss === "lulu"`、`aud === "<自己的应用 id>"`、`exp` 未过（允许 30 秒误差）、`iat` 不在未来太远。
4. 校验失败按下面的错误类别处理。

jose 的写法：

```ts
import { createLocalJWKSet, jwtVerify, type JWTPayload } from 'jose'

let cache = { at: 0, set: createLocalJWKSet({ keys: [] }) }

async function verifier() {
  if (Date.now() - cache.at > 5 * 60_000) {
    // 不认识的 kid 也要重新取。
    const response = await fetch('https://lulu.example.com/.well-known/jwks.json')
    if (!response.ok) throw new Error(`jwks ${response.status}`)
    cache = { at: Date.now(), set: createLocalJWKSet(await response.json()) }
  }
  return cache.set
}

export async function verifyAppToken(token: string): Promise<JWTPayload> {
  const { payload } = await jwtVerify(token, await verifier(), {
    issuer: 'lulu',
    audience: 'gen-studio',
    algorithms: ['EdDSA'],
    clockTolerance: 30,
  })
  return payload
}
```

只接受 `Authorization: Bearer <token>`。不要用 Cookie 传，也不要放进页面地址或日志。

## 刷新

令牌 10 分钟过期。应用在启动和每次请求前检查：离 `expiresAt` 不到 5 分钟就重新拿一次。一次令牌只给一个页面用；页面刷新后重新从外壳拿。

## 页面里怎么拿

从噜噜加载客户端：

```html
<script src="https://lulu.example.com/zing-app.js"></script>
```

有外壳时：

```ts
const auth = await window.zing?.use('auth')
const { token, expiresAt } = await auth.getToken()

const theme = await window.zing?.use('theme')
theme?.onChange((scheme) => document.documentElement.classList.toggle('dark', scheme === 'dark'))
```

没有 `window.zing`（直接打开、或被别处嵌入）时走应用自己的登录方式（OIDC / Bearer / 单人模式）。客户端带 `?__zing=<nonce>` 的地址加载，外壳只认这个 nonce 和这个 iframe。

主题也用外壳同步：初始 `theme.scheme`，之后 `onChange`。不要只靠 `prefers-color-scheme`，噜噜里的亮暗选择不一定跟系统一致。

## 错误类别

接口出错时是 `{ "error": { "code": "...", "message": "..." } }`：

| HTTP | code | 意思 | 应用怎么办 |
|---|---|---|---|
| 400 | `unknown_audience` | `aud` 没登记 | 确认应用 id 拼写，找噜噜侧登记 |
| 400 | `invalid_input` | `theme` 不是 light/dark | 修正请求 |
| 401 | `app_token_login_required` | 没有登录会话 | 提示用户回噜噜登录，或走独立登录 |

外壳把接口的 code 原样放进 `auth.getToken()` 的错误里。验签一侧的错误由应用自己分类：

| 情况 | 处理 |
|---|---|
| 签名、`kid`、算法不对 | 401，重新取一次公钥集合再验 |
| `aud` 不对 | 401，不要换成别的应用 id 重试 |
| `exp` 过期 | 重新 `getToken()`；拿不到就让用户回噜噜 |
| 公钥端点 5xx / 网络失败 | 503，可重试；有缓存就先用缓存 |

## 部署要求

- 应用配置 `LULU_URL`（如 `https://lulu.example.com`）：公钥、客户端脚本和相对 `picture` 都用它拼。
- 应用要允许被噜噜嵌入：`Content-Security-Policy: frame-ancestors https://lulu.example.com`（不要发 `X-Frame-Options: DENY`）。
- 外壳 iframe 带 `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"`；`allow-same-origin` 保证应用自己的存储可用。
- 媒体标签加载不了 Header，图片、音视频用单资源短期签名地址，不要带主令牌。
- 令牌只代表“这个人”，不代表“这个页面有联网权限”；应用自己的接口仍要按 `sub` 做授权。
