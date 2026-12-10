import { readFile } from 'node:fs/promises'
import path from 'node:path'

import type { ConnectorTool } from '@cellar/shared'
import { ConnectorError } from './types.js'

/** `apps/web/public/help`, same depth from `src/connectors` and `dist/connectors`. */
const HELP_DIR = new URL('../../../web/public/help/', import.meta.url)
const PAGE_RE = /^[a-z0-9-]+(?:\/[a-z0-9-]+)*\.md$/
const MAX_BYTES = 64 * 1024

/**
 * Platform skill: a short pointer to the help docs instead of a copy. One page
 * is read on demand so updates to the docs reach the Agent without a redeploy.
 */
export const HELP_SKILL = `---
name: zings-help
description: 问噜噜怎么用、站内功能在哪操作（买噜噜、铸造、换形象、网页、点数、账号、主动来看看、安静时段、记忆、关于我、模型、用量、定时、连接、微信飞书企业微信、变身规则、反馈、临时会话、好友、私聊、群聊、形象、动作）时，先读帮助目录再读对应页
---

用户问“怎么用噜噜”“在哪里买噜噜 / 铸造 / 换形象 / 分享网页 / 改记忆 / 开主动来看看 / 连微信 / 设定时 / 换模型”这类问题时：

噜噜自己的设置都在噜噜页，先读 read_help("lulu.md") 能看到每一项在哪。

1. 先调用 read_help("index.md") 看目录，再按需要读过的那一页（例如 read_help("shop.md")）。
2. 回答时给帮助文档里出现过的那个站内链接，不自己编地址。
3. 文档里没写的就直说平台还没做这个功能，别猜；让用户去问管理员。

帮助总目录也在站点里：/help
`

export const HELP_TOOLS: ConnectorTool[] = [
  {
    name: 'zings-help',
    title: '怎么用噜噜',
    description: '站内功能怎么用：问“在哪买噜噜”“怎么铸造”“网页在哪”“记忆、模型、定时、连接在哪”“好友、私聊、群聊怎么用”“噜噜的形象、动作在哪看”“怎么用噜噜”时先读它，再按提示读帮助页。',
    dir: '/home/.skills/builtin/zings-help',
    base: '/home/.skills/builtin',
  },
  {
    name: 'read_help',
    title: '读帮助页',
    description: '按路径读一页站内帮助（例：index.md、shop.md）。只能读帮助目录里的文件。',
    dir: '/home/.skills/builtin/zings-help',
    base: '/home/.skills/builtin',
    agentHidden: true,
  },
]

/** Reads one help page by relative path; `..` and absolute paths are rejected. */
export async function readHelp(page: string): Promise<{ path: string; content: string }> {
  const file = page.trim() || 'index.md'
  if (!PAGE_RE.test(file)) throw new ConnectorError('not_installed', `帮助页路径不对：${file}`)
  const dir = HELP_DIR.pathname
  const target = path.resolve(dir, file)
  if (!target.startsWith(dir)) throw new ConnectorError('not_installed', `帮助里没有这一页：${file}`)
  try {
    const buffer = await readFile(target)
    if (buffer.byteLength > MAX_BYTES) throw new ConnectorError('upstream_error', '帮助页太长')
    return { path: file, content: buffer.toString('utf8') }
  } catch (error) {
    if (error instanceof ConnectorError) throw error
    throw new ConnectorError('not_installed', `帮助里没有这一页：${file}`)
  }
}
