# 端到端与验收

连 `http://127.0.0.1:3020` 的真栈，用 `secrets/accounts.txt` 里的示例账号。临时栈用 `scripts/instance.sh up <名字> --build` 起，测完 `down`。

```bash
node e2e/run.mjs 1      # 调研 + Markdown 报告
node e2e/run.mjs 2      # 番茄钟网页 + 预览
node e2e/run.mjs 3      # 上传 CSV，L1 里 pandas/matplotlib 出图 + 结论
node e2e/run.mjs 4      # L2 浏览器打开公开页、截图、总结
node e2e/run.mjs 5      # 两个示例同事并发，管理员页看沙箱
node e2e/run.mjs 6      # 房贷计算网页 + 内嵌预览

E2E_USER=demo-zhang node e2e/run.mjs 1   # 用演示账号跑
node e2e/all.mjs        # 全跑
```

每次结果写 `e2e/shots/scenario-<n>-result.json`，事件流写 `scenario-<n>-events.json`，过程截图同目录（都不进 git）。

预览网关自测（先以 `qa-i-wang` 登录并拿它的一个任务作临时入口；覆盖签名/过期/伪造/穿越/方法/坏 cookie/未登录共 11 项）：

```bash
node e2e/gate-selftest.mjs
```

不碰生产的网关自测自带假网关和假 API：`node deploy/preview-gate.selftest.mjs`。

## 其余工具

- `https-smoke.mjs`、`public-smoke.mjs`：公网入口和证书。
- `perf.mjs`、`pick.mjs`：延迟采样、点选链路。
- `relay-check.sh`、`relay-sim.sh`：中继端到端和模拟。
- `models-real.sh`、`connectors-real.sh`：真实模型、真实连接器。
- `a63-stability.test.ts`、`a64-revote.test.ts`、`a64-sheet.test.ts`：专项回归，跑法要带实例环境文件：
  `A63_ENV=<env.json> npx vitest run e2e/a63-stability.test.ts`，a64 同理（`A64_ENV`）。
