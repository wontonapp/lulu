# capsule-club-ui（只取引擎）

- 来源：<https://github.com/finktheartist/capsule-club-ui>
- 提交：`924d95f2fa16ba9b4589c4a2c5ea95ad08777357`
- 许可证：MIT，© 2026 Justin Fink (finktheartist)，原文见同目录 `LICENSE`
- 取了什么：`engine/cc-engine.js` 一个文件，原样未改。sha256 `94efcd4b49619fd1251dbce306d36c1ca4528701844d1ae29f75026adc3b6803`
- 没取什么：`components/` 下的全部组件页面、音效文件、贴纸图片，以及它页面里用的 jsdelivr 和 Google Fonts 引用

引擎只依赖 `three`，上游 import map 用的是 0.170.0，这里走 npm 的同一版本。

扭蛋机的场景、动画和界面在 `apps/web/src/features/pets/capsule/`，是本仓库自己写的；引擎导出的 `sfx`（合成音效）和贴纸加载没有被引用，不会进构建产物。类型声明在 `apps/web/src/features/pets/capsule/engine.d.ts`。

升级：换成新提交的同名文件，更新上面的提交号和 sha256，对照它的 import map 核对 `three` 版本。
