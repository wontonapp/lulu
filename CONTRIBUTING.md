# 参与开发

## 改了用户看得见的东西，同一次提交里改帮助

帮助文档在 `apps/web/public/help/`，一个功能一页，总目录是 `index.md`。页面在 `/help`，Zing 也会读它来回答用法问题。

- 加新页面：在 `apps/web/src/routes.ts` 加路由，同时在帮助里写一页，或者把路径放进 `HELP_EXEMPT` 并写理由。
- 改页面路径或操作步骤：把帮助里的链接和文字一起改。
- 新页面必须在客户端可达，链接一律写站内路径（`/pets/shop`），不要写完整域名。

两条约定由 `apps/api/test/help.test.ts` 检查：帮助里的站内链接必须能匹配路由表，每个页面必须有帮助或排除理由。加页面不写帮助，测试就红。

## 界面文字

> Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

> “普通 80% · 稀有 17% · 隐藏 3%；开到的角色就是你的，多出来的可以卖、送或换。”这类说明感太强的内容太多了，需要改进。

- 分组、顺序、位置、标题和图标已经说明的，不再加副标题、说明文字或标签重复一遍。
- 默认删，不默认缩。解释功能怎么工作、设置项做什么、下一步点哪里的句子都删；设置页每行只留标签和控件。
- 空状态只留“还没有 X”，加主要按钮，不写引导句。
- 填写示例挪进 placeholder，不留成说明行。说明删掉后按钮意思不清的，改按钮文字。
- 规则、概率、计算方式放 `apps/web/public/help/`。
- 只有这几类照常写清楚：错误、权限、来源（例如“未审核”）；不可逆确认；额度、限制和状态数字；表单格式要求。
- 人叫“噜噜”，量词用“只”；有具体一只时用它的名字，不写 Agent、助手、宠物。

## 提交前

```bash
npm run check
npm test
```

`npm run check` 只做类型检查，`npm test` 跑各工作区的测试。两边都要过。

测试会调系统工具：ffmpeg/ffprobe、poppler-utils（pdfinfo/pdftotext/pdftoppm）、sqlite3 和 Noto CJK 字体。Debian/Ubuntu 上装 `ffmpeg poppler-utils sqlite3 fonts-noto-cjk`；缺了不是断言失败，是整组起不来。
