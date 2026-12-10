import { jsonSchema, tool, type ToolSet } from 'ai'

import type { HistoryService } from './service.js'
import { ToolError } from '../tools.js'

const OBJECT = { type: 'object', additionalProperties: false } as const

interface Hook {
  userId: string
  taskId: string
  kind: 'main' | 'side' | 'task' | 'friend' | 'group' | 'cobuild'
}

/** Five read-only tools for the owner's chats; a side chat only searches the main, a card keeps all five for older work. */
export const HISTORY_TOOL_NAMES = ['search_history', 'read_history', 'list_work', 'list_work_files', 'read_work_file']

export function buildHistoryTools(service: HistoryService, hook: Hook): ToolSet {
  if (hook.kind !== 'main' && hook.kind !== 'side' && hook.kind !== 'task') return {}
  const main = hook.kind === 'main' || hook.kind === 'task'
  const tools: ToolSet = {}
  const run = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
      return await work()
    } catch (error) {
      const code = (error as { code?: string }).code
      const message = (error as Error).message || '查不到'
      throw new ToolError(code === 'invalid_input' ? 'invalid_input' : 'tool_failed', message)
    }
  }

  tools.search_history = tool({
    description: '按关键词搜自己和噜噜的聊天记录（消息、标题、进展、文件名），最多 6 条，每条片段不超过 200 字。先用它找，再用 read_history 翻上下文。',
    inputSchema: jsonSchema({
      ...OBJECT,
      properties: {
        query: { type: 'string', description: '要搜的词，中文一两个字也可以' },
        limit: { type: 'number', description: '条数，最多 6' },
        cursor: { type: 'string', description: '上一页返回的 next' },
      },
      required: ['query'],
    }),
    execute: (args: Record<string, unknown>, options: { toolCallId: string }) =>
      run(() => service.search(hook.userId, hook.kind, hook.taskId, { query: String(args.query ?? ''), ...(typeof args.limit === 'number' ? { limit: args.limit } : {}), ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}) })),
  })

  tools.read_history = tool({
    description: '按一条消息的 id 往前或往后翻这个对话的原文，最多 8 条，每条 350 字；长消息用返回的 cursor 续读。',
    inputSchema: jsonSchema({
      ...OBJECT,
      properties: {
        work_id: { type: 'string', description: '要读的对话 id；不填读当前对话（临时会话读主对话）' },
        anchor: { type: 'string', description: '从哪条消息开始，用搜索结果里的 messageId' },
        direction: { type: 'string', enum: ['before', 'after'], description: '往前还是往后，默认 before' },
        cursor: { type: 'string', description: '长消息续读或翻页游标' },
      },
      required: ['anchor'],
    }),
    execute: (args: Record<string, unknown>, options: { toolCallId: string }) =>
      run(() =>
        service.read(hook.userId, hook.kind, hook.taskId, {
          ...(typeof args.work_id === 'string' ? { workId: args.work_id } : {}),
          anchor: String(args.anchor ?? ''),
          ...(args.direction === 'after' ? { direction: 'after' as const } : {}),
          ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}),
        }),
      ),
  })

  if (!main) return tools

  tools.list_work = tool({
    description: '用户问“刚才那个网页做好了吗”“另外那件事怎样了”时，先用它列临时会话和后台卡片：带状态、一句话进展和文件（名字、版本、能不能预览、发没发布）。默认 5 条最多 10 条，当前主对话在最前（current: true），每条都带文件。',
    inputSchema: jsonSchema({
      ...OBJECT,
      properties: {
        query: { type: 'string', description: '按标题或进展过滤，可空' },
        status: { type: 'string', enum: ['queued', 'running', 'waiting_user', 'done', 'failed', 'cancelled', 'interrupted'], description: '按状态过滤，可空' },
        limit: { type: 'number', description: '条数，默认 5，最多 10' },
        cursor: { type: 'string', description: '上一页返回的 next' },
      },
    }),
    execute: (args: Record<string, unknown>, options: { toolCallId: string }) =>
      run(() => service.listWork(hook.userId, { ...(typeof args.query === 'string' ? { query: args.query } : {}), ...(typeof args.status === 'string' ? { status: args.status } : {}), ...(typeof args.limit === 'number' ? { limit: args.limit } : {}), ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}) })),
  })

  tools.list_work_files = tool({
    description: '列一个临时会话或后台卡片交付过的文件，最多 16 项，带版本、能不能预览、发没发布。',
    inputSchema: jsonSchema({ ...OBJECT, properties: { work_id: { type: 'string', description: '对话或任务 id' } }, required: ['work_id'] }),
    execute: (args: Record<string, unknown>, options: { toolCallId: string }) => run(() => service.listFiles(hook.userId, hook.kind, hook.taskId, String(args.work_id ?? ''))),
  })

  tools.read_work_file = tool({
    description: '读一个交付文件，必须带 list_work_files 给的版本号，每次最多 1200 字，长内容用 cursor 续读；HTML 返回源码。',
    inputSchema: jsonSchema({
      ...OBJECT,
      properties: {
        work_id: { type: 'string', description: '对话 id' },
        file_id: { type: 'string', description: 'list_work_files 返回的 id' },
        version: { type: 'number', description: 'list_work_files 返回的 version' },
        cursor: { type: 'string', description: '续读游标' },
      },
      required: ['work_id', 'file_id', 'version'],
    }),
    execute: (args: Record<string, unknown>, options: { toolCallId: string }) =>
      run(() =>
        service.readFile(hook.userId, hook.kind, hook.taskId, {
          workId: String(args.work_id ?? ''),
          fileId: String(args.file_id ?? ''),
          version: Number(args.version),
          ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}),
        }),
      ),
  })

  return tools
}
