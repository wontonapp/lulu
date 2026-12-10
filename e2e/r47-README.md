# R47 打开长对话的量法

只量生产包，不量开发服务器。先构建 `apps/web`，再起预览服务，把两个本地地址传给量法脚本。所有登录都读必填的 `--user` 和 `--password-file`，不默认管理员；`--api`、`--base` 只接受本机地址。

```sh
npm run build -w apps/web
node e2e/r47-preview.mjs --dist apps/web/dist --api http://127.0.0.1:3323 --port 3324

# 冷/二次打开，逐阶段输出请求数、字节、首屏与对齐
node e2e/r47-open.mjs --base http://127.0.0.1:3324 --api http://127.0.0.1:3323 \
  --task <id> --user <name> --password-file <file> --label before
node e2e/r47-open.mjs --base http://127.0.0.1:3324 --api http://127.0.0.1:3323 \
  --task <id> --user <name> --password-file <file> --label before --skip-cold
node e2e/r47-open.mjs --base http://127.0.0.1:3324 --api http://127.0.0.1:3323 \
  --task <id> --user <name> --password-file <file> --label miss --skip-cold --block-api

# 录冷打开和二次打开两段
node e2e/r47-video.mjs --base http://127.0.0.1:3324 --api http://127.0.0.1:3323 \
  --user <name> --password-file <file> --out /tmp/r47-video

# 打开正在跑的旁聊，确认从 liveFrom 接上并出字
node e2e/r47-live.mjs --base http://127.0.0.1:3324 --api http://127.0.0.1:3323 \
  --user <name> --password-file <file> --side <taskId>
```

`--skip-cold` 只量二次打开，`--block-api` 用来证明缓存先画。预览服务把 `/api` 流式反代，SSE 不会被缓冲；静态文件只在 `--dist` 目录内查找。参数和输出字段写在每个文件开头。

**R47 实测二次打开首屏 830 ms、对齐 2.10 s，未达到 300 ms 首屏 / 1 s 对齐目标**：当时主要耗在 4 倍 CPU 下解析约 500 KB 生产包（约 1 秒），数据只占日志到首屏约 1 MB→50 KB 这一段；真机不降速会更快，但这里不折算。
