# 埋点与实验

事件目录在 `packages/shared/src/analytics.ts`，前后端共用。运行时只接受目录里的事件和字段，未知事件、未知字段、超长字符串都会报错。事件只放行为：用户、会话、时间、路由、设备、实验分组和少量数字/枚举，不放正文、文件名、提示词、令牌和网页内容。

每个事件和已知的枚举取值都有中文名（`ANALYTICS_EVENT_LABELS`、`ANALYTICS_VALUE_LABELS`），后台只显示中文；目录外的取值显示“其他”，不显示原文。契约测试要求每个事件和每个枚举值都有中文名。

## 哪里记

- 服务端在写路径里直接调 `Analytics.track()`：注册、登录、引导、发消息、看到没看到、第一个字、前台回话、任务状态、连接器、微信绑定、噜噜主动与回复、好友、群、铸造、扭蛋、药水、交易、悬赏、签到、共建、用量上限。
- 前端只记页面浏览、打开耗时、底栏、带 `data-track` 的按钮、出错和重试。事件攒到 20 条或页面隐藏时用 `sendBeacon` 一次发出，不开定时器。
- 写入先进入内存队列，`setImmediate` 时一次事务落库；管理页查询前和进程关闭前会刷新。事件保留 400 天，启动时顺手清一次。

## 后台

管理后台“分析”分区，每个分区和每个实验结果都有自己的地址，刷新和返回都回到原处：

- `/admin/analytics`：日活、周活、月活、新注册、按注册周留存、一周未回的人及其最后行为、噜噜主动后的回复；
- `/admin/analytics/funnel`：预置新手引导和第一个任务，也可以自己拼事件和每步时限；
- `/admin/analytics/features`：按目录功能统计人数和次数，没人用的排最前；
- `/admin/analytics/timeline`：任意用户的时间线；
- `/admin/analytics/experiments`：建实验或开关、设分组和比例、主要指标、护栏、时间；
- `/admin/analytics/experiments/<key>`：结果页给人数、转化率、相对提升、95% 区间、p 值和胜率，样本不足写“还看不出来”，比例偏了报 SRM；检验方法收在“怎么算的”。

所有 `/api/admin/analytics/*`、`/api/admin/experiments*` 只给管理员，其他人 403。

## 实验和开关

分组按 `sha256(实验 key:用户 id)` 确定性取桶，同一个人永远是同一组；第一次真正求值会持久化分组并记一条曝光，之后不再重复。前后端都能问，服务端说了算：

```ts
experiments.variantFor('onboarding_v2', user) // { variant, enabled, enrolled }
```

```http
GET /api/experiments/onboarding_v2
```

R37 的引导实验 key 定为 `onboarding.flow`，完成事件是 `onboarding.completed`，目录里已占位。

比例在创建时归一化保存，之后再改不影响已分的人。统计用两比例 z 检验和 Beta(1,1) 正态近似的胜率，样本门槛每组 100 人，SRM p<0.001 报警。开关就是不想设主要指标的实验，分组返回 `control` 即关闭。

事件和实验表都在现有 `atelier.db` 里，不另开库，跟着现有备份走。

以后要转发到 PostHog 这类服务，只需在 `Analytics.#push` 之外加一个出口，事件目录和调用点不动。
