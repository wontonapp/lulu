import { describe, expect, it } from 'vitest'

import { foldEvents, type WireEvent } from '../src/lib/task-view'
import { dropRestatedTail, toThreadMessages } from '../src/lib/thread-messages'

let seq = 0
const ev = (kind: string, payload: Record<string, unknown>): WireEvent => ({
  seq: ++seq,
  ts: new Date(Date.UTC(2026, 11, 2, 0, 0, seq)).toISOString(),
  kind,
  payload: { taskId: 't1', ...payload },
})

function run(): WireEvent[] {
  seq = 0
  return [
    ev('task.created', { prompt: '算一下 2**10' }),
    ev('message.user', { messageId: 'm1', text: '算一下 2**10' }),
    ev('task.status', { status: 'running' }),
    ev('tool.call', { callId: 'p', name: 'plan.update', args: { steps: ['算', '交付'] } }),
    ev('plan.updated', { steps: [{ id: 's1', title: '算', status: 'pending' }, { id: 's2', title: '交付', status: 'pending' }] }),
    ev('tool.call', { callId: 'c1', name: 'python.run', args: { code: 'print(2**10)' } }),
    ev('terminal.output', { callId: 'c1', stream: 'stdout', chunk: '1024\n' }),
    ev('tool.result', { callId: 'c1', ok: true, result: { exitCode: 0 } }),
    ev('step.finished', { stepId: 's1', status: 'done' }),
    ev('task.token', { messageId: 'a1', text: '结果是 ' }),
    ev('task.token', { messageId: 'a1', text: '1024' }),
    ev('ask.user', { questionId: 'q1', question: '要写成文件吗？' }),
    ev('task.status', { status: 'waiting_user' }),
    ev('message.user', { messageId: 'm2', text: '要' }),
    ev('deliverable.created', { deliverableId: 'd1', name: 'out.txt', path: 'out.txt', size: 4, mime: 'text/plain' }),
    ev('task.status', { status: 'done' }),
    ev('task.finished', { usage: { inputTokens: 1, outputTokens: 2 } }),
  ]
}

describe('task event fold', () => {
  it('keeps the prompt once and groups work under the user turn', () => {
    const view = foldEvents(run())
    expect(view.turns.map((t) => t.user?.text)).toEqual(['算一下 2**10', '要'])
    const kinds = view.turns[0]!.parts.map((p) => p.kind)
    expect(kinds).toEqual(['plan', 'tool', 'text', 'ask'])
    expect(view.turns[0]!.parts.find((p) => p.kind === 'text')).toMatchObject({ text: '结果是 1024' })
  })

  it('tracks plan, tool output, answered questions and deliverables', () => {
    const view = foldEvents(run())
    expect(view.plan.map((s) => s.status)).toEqual(['done', 'pending'])
    expect(view.tools.c1).toMatchObject({ done: true, ok: true, output: '1024\n' })
    expect(view.terminal.map((l) => l.stream)).toEqual(['cmd', 'stdout'])
    expect(view.ask).toMatchObject({ questionId: 'q1', answered: true })
    expect(view.deliverables.map((d) => d.name)).toEqual(['out.txt'])
    expect(view.status).toBe('done')
  })

  it('replays any prefix: the timeline shows the task as it was', () => {
    const events = run()
    const atTool = events.find((e) => e.kind === 'tool.call' && e.payload.name === 'python.run')!.seq
    const view = foldEvents(events, atTool)
    expect(view.status).toBe('running')
    expect(view.tools.c1?.done).toBe(false)
    expect(view.terminal).toHaveLength(1)
    expect(view.deliverables).toHaveLength(0)
  })

  it('ignores kinds it does not know and duplicate sequence numbers', () => {
    const events = run()
    const noisy = [...events.slice(0, 3), { ...events[2]!, kind: 'future.thing' }, events[2]!, ...events.slice(3)]
    expect(foldEvents(noisy)).toEqual(foldEvents(events))
  })

  it('folds a finished turn into one process block above the answer, keeping the question', () => {
    const view = foldEvents(run())
    const messages = toThreadMessages(view, false)
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    const first = messages[1]!.content as readonly { type: string; data?: { parts?: { kind: string }[]; callIds?: string[]; steps?: number } }[]
    expect(first.map((p) => p.type)).toEqual(['data-process', 'text', 'data-ask'])
    expect(first[0]!.data?.parts?.map((p) => p.kind)).toEqual(['plan', 'tool'])
    expect(first[0]!.data?.steps).toBe(1)
  })

  it('folds consecutive tool calls into one group and lets text and cards break it', () => {
    seq = 0
    const events = [
      ev('task.created', { prompt: '做表' }),
      ev('message.user', { messageId: 'm1', text: '做表' }),
      ev('task.status', { status: 'running' }),
      ev('tool.call', { callId: 'a', name: 'web.search', args: { query: '数据' } }),
      ev('tool.result', { callId: 'a', ok: true }),
      ev('tool.call', { callId: 'b', name: 'file.write', args: { path: 'out.md', content: 'x' } }),
      ev('tool.result', { callId: 'b', ok: true }),
      ev('task.token', { messageId: 'a1', text: '写好了' }),
      ev('deliverable.created', { deliverableId: 'd1', name: 'out.md', path: 'out.md', size: 1, mime: 'text/markdown' }),
      ev('tool.call', { callId: 'c', name: 'file.read', args: { path: 'out.md' } }),
    ]
    const types = () =>
      (toThreadMessages(foldEvents(events), true)[1]!.content as readonly { type: string; data?: { parts?: { kind: string }[]; live?: boolean } }[])
    expect(types().map((p) => p.type)).toEqual(['data-process', 'text', 'data-deliverable', 'data-process'])
    expect(types()[0]!.data?.parts?.filter((part) => part.kind === 'tool')).toHaveLength(2)
    expect(types()[3]!.data).toMatchObject({ live: true })
    expect(types()[3]!.data?.parts).toHaveLength(1)
  })

  it('shows the finish summary once even when the reply repeats it at the end', () => {
    seq = 0
    const events = [
      ev('task.created', { prompt: '算' }),
      ev('message.user', { messageId: 'm1', text: '算' }),
      ev('tool.call', { callId: 'f', name: 'task.finish', args: { summary: '算完了，结果 1024。' } }),
      ev('task.token', { messageId: 'a1', text: '结果在 out.txt。\n\n算完了，结果 1024。' }),
      ev('task.token', { messageId: 'a2', text: '算完了，结果 1024。' }),
    ]
    const content = toThreadMessages(foldEvents(events), false)[1]!.content as readonly { type: string; text?: string }[]
    expect(content.filter((p) => p.type === 'text').map((p) => p.text)).toEqual(['结果在 out.txt。'])
    const process = content.find((p) => p.type === 'data-process') as { data?: { parts?: { kind: string; text?: string }[] } }
    expect(process.data?.parts?.at(-1)).toMatchObject({ kind: 'notice', text: '完成' })
  })

  it('strips a summary repeated at the start of the reply', () => {
    seq = 0
    const events = [
      ev('message.user', { messageId: 'm1', text: '看合同' }),
      ev('tool.call', { callId: 'f', name: 'task.finish', args: { summary: '文件打不开，请重新导出。' } }),
      ev('task.token', { messageId: 'a1', text: '文件打不开，请重新导出。\n\n正常导出的原件也行。\n\n文件打不开，请重新导出。' }),
    ]
    const content = toThreadMessages(foldEvents(events), false)[1]!.content as readonly { type: string; text?: string }[]
    expect(content.filter((p) => p.type === 'text').map((p) => p.text)).toEqual(['正常导出的原件也行。'])
    expect(content.filter((p) => p.type === 'data-summary')).toHaveLength(0)
  })

  it('keeps the paraphrase and caveats but drops the exact summary copy', () => {
    seq = 0
    const events = [
      ev('message.user', { messageId: 'm1', text: '做 PPT' }),
      ev('tool.call', { callId: 'f', name: 'task.finish', args: { summary: '生成了 3 页 Q3 销售复盘 PPT（封面、7–9 月柱状走势、一句结论），版式留白干净并检查过。' } }),
      ev('task.token', { messageId: 'a1', text: [
        'PPT 做好了：封面、7–9 月柱状走势（另附季度合计和环比）、一页结论“三个月连续上升，9 月 34 万为季度最高”。整体是大留白，只用一个蓝色做重点，版式检查过了。',
        '季度合计 97 万和环比百分比是我按原数算出来的；“Q4 保持增长”那句建议是我加的。',
        '生成了 3 页 Q3 销售复盘 PPT（封面、7–9 月柱状走势、一句结论），版式留白干净并检查过。',
      ].join('\n\n') }),
    ]
    const content = toThreadMessages(foldEvents(events), false)[1]!.content as readonly { type: string; text?: string }[]
    const text = content.filter((p) => p.type === 'text').map((p) => p.text).join('\n\n')
    expect(text).toContain('PPT 做好了')
    expect(text).toContain('季度合计 97 万')
    expect(text).not.toContain('生成了 3 页 Q3 销售复盘 PPT')
    expect(content.filter((p) => p.type === 'data-summary')).toHaveLength(0)
  })

  it('keeps a detailed reply that only echoes the finish summary', () => {
    seq = 0
    const events = [
      ev('message.user', { messageId: 'm1', text: '做周会汇报 PPT' }),
      ev('tool.call', { callId: 'f', name: 'task.finish', args: { summary: '已做好周会汇报 PPT，共 8 页，数字和原表一致。' } }),
      ev('task.token', {
        messageId: 'a1',
        text: '周会汇报 PPT 共 8 页：第 1 页封面；第 2 页三季度总销售额 312 万，同比增长 18%；第 3 页分区域，华东占 41%；第 8 页需要的支持。数字和原表一致。',
      }),
    ]
    const content = toThreadMessages(foldEvents(events), false)[1]!.content as readonly { type: string; text?: string }[]
    const text = content.filter((p) => p.type === 'text').map((p) => p.text).join('\n\n')
    expect(text).toContain('第 2 页三季度总销售额 312 万')
    expect(text).toContain('第 8 页需要的支持')
    expect(content.filter((p) => p.type === 'data-summary')).toHaveLength(0)
  })

  it('drops a paragraph that is already covered by the finish summary', () => {
    seq = 0
    const events = [
      ev('message.user', { messageId: 'm1', text: '做周会汇报 PPT' }),
      ev('tool.call', { callId: 'f', name: 'task.finish', args: { summary: '已做好周会汇报 PPT，共 8 页，数字和原表一致。' } }),
      ev('task.token', {
        messageId: 'a1',
        text: '源表在附件里，没有改动。\n\n已经做好周会汇报 PPT，共 8 页，数字和原表一致。',
      }),
    ]
    const content = toThreadMessages(foldEvents(events), false)[1]!.content as readonly { type: string; text?: string }[]
    expect(content.filter((p) => p.type === 'text').map((p) => p.text)).toEqual(['源表在附件里，没有改动。'])
    expect(content.filter((p) => p.type === 'data-summary')).toHaveLength(0)
  })

  it('drops a closing paragraph that restates the reply when no finish summary exists', () => {
    seq = 0
    const reply = [
      '第 3 页两处都改好了，文件还是 `Q3销售复盘_周会汇报.pptx`，仍是 8 页，其他页没碰。',
      '- 图表从 11.6 英寸缩到 10.2 英寸并上移，底边降到 6.23 英寸；下面的说明卡移到 6.32 英寸并压薄。横轴 7、8、9 月完整露出。',
      '- 图里的年份改成 2026 Q3，实际渲染出来确认过。',
      '`check-pptx` 跑过并通过：8 页，无重叠、出血、过小字号。',
      '已修好第 3 页：图表上移，横轴 7、8、9 月完整露出，年份改为 2026 Q3，check-pptx 通过，8 页。',
    ].join('\n\n')
    const events = [
      ev('message.user', { messageId: 'm1', text: '改第 3 页' }),
      ev('task.token', { messageId: 'a1', text: reply }),
      ev('task.status', { status: 'done' }),
    ]
    const content = toThreadMessages(foldEvents(events), false)[1]!.content as readonly { type: string; text?: string }[]
    const text = content.filter((p) => p.type === 'text').map((p) => p.text).join('\n\n')
    expect(text).toContain('第 3 页两处都改好了')
    expect(text).toContain('`check-pptx` 跑过并通过')
    expect(text).not.toContain('已修好第 3 页')
  })

  it('keeps a restated closing paragraph that names a new number or assumption', () => {
    const before = '第 3 页两处都改好了，文件仍是 8 页，其他页没碰。图表上移，横轴三个月完整露出，年份改成 2026 Q3，检查通过。'
    expect(dropRestatedTail(`${before}\n\n已改好第 3 页；另外第 6 页的目标 98 万是我假设的，请确认`)).toContain('98 万')
    expect(dropRestatedTail(`${before}\n\n已改好第 3 页：图表上移，横轴完整露出，第 6 页的目标 98 万待定`)).toContain('98 万')
  })

  it('drops a purely restated closing paragraph at the higher threshold', () => {
    const before = '第 3 页两处都改好了，文件仍是 8 页，其他页没碰。图表上移，横轴三个月完整露出，年份改成 2026 Q3，检查通过。'
    const tail = '已修好第 3 页：图表上移，横轴三个月完整露出，年份改为 2026 Q3，检查通过。'
    expect(dropRestatedTail(`${before}\n\n${tail}`)).toBe(before)
  })

  it('keeps a closing paragraph that adds new information', () => {
    seq = 0
    const events = [
      ev('message.user', { messageId: 'm1', text: '查一下' }),
      ev('task.token', { messageId: 'a1', text: '三份资料都看过了，价格在 80 到 120 元之间。\n\n如果要下单，建议先问仓库还有没有现货。' }),
    ]
    const content = toThreadMessages(foldEvents(events), false)[1]!.content as readonly { type: string; text?: string }[]
    expect(content.filter((p) => p.type === 'text').map((p) => p.text)).toEqual([
      '三份资料都看过了，价格在 80 到 120 元之间。\n\n如果要下单，建议先问仓库还有没有现货。',
    ])
  })
  it('keeps a sentence whole when its last tokens trail the tool call it announced', () => {
    seq = 0
    const at = (ms: number, kind: string, payload: Record<string, unknown>): WireEvent => ({
      ...ev(kind, payload),
      ts: new Date(Date.UTC(2026, 11, 2, 0, 0, 0, ms)).toISOString(),
    })
    const events = [
      at(0, 'message.user', { messageId: 'm1', text: '跑一下' }),
      at(300, 'task.token', { messageId: 'a1', text: '我先' }),
      at(302, 'tool.call', { callId: 'p', name: 'plan.update', args: { steps: ['跑'] } }),
      at(302, 'plan.updated', { steps: [{ id: 's1', title: '跑', status: 'pending' }] }),
      at(303, 'task.token', { messageId: 'a1', text: '列个计划。' }),
      at(310, 'tool.call', { callId: 'c1', name: 'shell.run', args: { command: 'ls' } }),
      at(400, 'tool.result', { callId: 'c1', ok: true, result: { exitCode: 0 } }),
      at(700, 'task.token', { messageId: 'a1', text: '跑完了。' }),
    ]
    const parts = foldEvents(events).turns[0]!.parts
    expect(parts.map((p) => p.kind)).toEqual(['text', 'plan', 'tool', 'text'])
    expect(parts.filter((p) => p.kind === 'text').map((p) => (p as { text: string }).text)).toEqual(['我先列个计划。', '跑完了。'])
  })
})

describe('finished turn process block', () => {
  function task(): WireEvent[] {
    seq = 0
    return [
      ev('message.user', { messageId: 'm1', text: '写通知' }),
      ev('task.status', { status: 'running' }),
      ev('task.token', { messageId: 'a1', text: '我先查一下资料。' }),
      ev('tool.call', { callId: 'w1', name: 'web.search', args: { query: '电价' } }),
      ev('tool.result', { callId: 'w1', ok: true }),
      ev('task.token', { messageId: 'a1', text: '查到了，正在写。' }),
      ev('tool.call', { callId: 'f1', name: 'file.write', args: { path: '通知.docx' } }),
      ev('tool.result', { callId: 'f1', ok: true }),
      ev('deliverable.created', { deliverableId: 'd1', name: '通知.docx', path: '通知.docx', size: 20, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
      ev('task.token', { messageId: 'a1', text: '写好了，请查收。' }),
      ev('tool.call', { callId: 'fin', name: 'task.finish', args: { summary: '通知已交付。' } }),
      ev('task.token', { messageId: 'a2', text: '已回复。' }),
      ev('task.status', { status: 'done' }),
    ]
  }

  type ProcessContent = readonly { type: string; text?: string; data?: { parts?: { kind: string; text?: string }[]; steps?: number; failed?: number; warn?: boolean } }[]

  it('collects every process sentence and tool step above the final answer', () => {
    const content = toThreadMessages(foldEvents(task()), false)[1]!.content as ProcessContent
    expect(content.map((p) => p.type)).toEqual(['data-process', 'data-deliverable', 'text'])
    expect(content[0]!.data?.steps).toBe(2)
    expect(content[0]!.data?.parts?.map((p) => p.kind)).toEqual(['text', 'tool', 'text', 'tool', 'notice', 'text'])
    expect(content[0]!.data?.parts?.find((p) => p.kind === 'notice')?.text).toBe('完成')
    expect(content[2]!.text).toBe('写好了，请查收。')
  })

  it('leaves the running turn as before: process sentences visible, tools grouped', () => {
    const content = toThreadMessages(foldEvents(task()), true)[1]!.content as ProcessContent
    expect(content.map((p) => p.type)).toEqual(['text', 'data-process', 'text', 'data-process', 'data-deliverable', 'text', 'data-process', 'text'])
  })

  it('shows the original layout when step details are on', () => {
    const content = toThreadMessages(foldEvents(task()), false, true)[1]!.content as ProcessContent
    expect(content.map((p) => p.type)).toEqual(['text', 'tool-call', 'text', 'tool-call', 'data-deliverable', 'text', 'data-summary', 'text'])
  })

  it('does not warn on a successful turn that hit a failed step on the way', () => {
    seq = 0
    const events = [
      ev('message.user', { messageId: 'm1', text: '写通知' }),
      ev('task.status', { status: 'running' }),
      ev('tool.call', { callId: 'x', name: 'shell.run', args: { command: 'render' } }),
      ev('tool.result', { callId: 'x', ok: false, error: 'boom' }),
      ev('tool.call', { callId: 'y', name: 'file.write', args: { path: 'a.docx' } }),
      ev('tool.result', { callId: 'y', ok: true }),
      ev('task.token', { messageId: 'a1', text: '写好了。' }),
      ev('tool.call', { callId: 'fin', name: 'task.finish', args: { summary: '已交付。' } }),
      ev('task.status', { status: 'done' }),
    ]
    const content = toThreadMessages(foldEvents(events), false)[1]!.content as ProcessContent
    expect(content.find((p) => p.type === 'data-process')!.data).toMatchObject({ failed: 1, warn: false })
  })

  it('warns when the turn itself ends on the error', () => {
    seq = 0
    const events = [
      ev('message.user', { messageId: 'm1', text: '写通知' }),
      ev('task.status', { status: 'running' }),
      ev('tool.call', { callId: 'x', name: 'shell.run', args: { command: 'render' } }),
      ev('tool.result', { callId: 'x', ok: false, error: 'boom' }),
      ev('task.failed', { message: '渲染工具坏了', category: 'tool_failed' }),
    ]
    const content = toThreadMessages(foldEvents(events), false)[1]!.content as ProcessContent
    expect(content.find((p) => p.type === 'data-process')!.data).toMatchObject({ failed: 1, warn: true })
  })

  it('warns on the stopped turn after the user retries in a new turn', () => {
    seq = 0
    const events = [
      ev('message.user', { messageId: 'm1', text: '写通知' }),
      ev('task.status', { status: 'running' }),
      ev('tool.call', { callId: 'x', name: 'shell.run', args: { command: 'render' } }),
      ev('tool.result', { callId: 'x', ok: false, error: 'boom' }),
      ev('task.token', { messageId: 'a1', text: '先试一下。' }),
      ev('task.failed', { message: '渲染工具坏了', category: 'tool_failed' }),
      ev('message.user', { messageId: 'm2', text: '再试一次' }),
      ev('task.status', { status: 'running' }),
      ev('tool.call', { callId: 'y', name: 'file.write', args: { path: 'a.docx' } }),
      ev('tool.result', { callId: 'y', ok: true }),
      ev('task.token', { messageId: 'a2', text: '写好了。' }),
      ev('task.status', { status: 'done' }),
    ]
    const messages = toThreadMessages(foldEvents(events), false)
    const warnOf = (index: number): boolean | undefined =>
      (messages[index]!.content as ProcessContent).find((p) => p.type === 'data-process')?.data?.warn
    expect(warnOf(1)).toBe(true)
    expect(warnOf(3)).toBe(false)
  })

  it('shows the resume notice as a quiet line in the turn', () => {
    seq = 0
    const view = foldEvents([
      ev('message.user', { messageId: 'm1', text: '写周报' }),
      ev('task.status', { status: 'interrupted' }),
      ev('task.notice', { text: '服务器刚更新过，已经接着做了' }),
      ev('task.status', { status: 'running' }),
    ])
    expect(view.turns[0]!.parts).toContainEqual({ kind: 'notice', tone: 'muted', text: '服务器刚更新过，已经接着做了' })
  })

  it('shows a plain phrase instead of the signed preview address', () => {
    seq = 0
    const url = 'http://192.0.2.10:3020/p/t1/index.html?exp=1765000000&sig=abc_DEF-123'
    const events = [
      ev('message.user', { messageId: 'm1', text: '做网页' }),
      ev('tool.call', { callId: 'p', name: 'preview.publish', args: { file: 'index.html' } }),
      ev('task.token', { messageId: 'a1', text: `网页做好了：${url}` }),
      ev('message.assistant', { messageId: 'a1', state: 'end' }),
    ]
    const content = toThreadMessages(foldEvents(events), false)[1]!.content as readonly { type: string; text?: string }[]
    expect(content.filter((p) => p.type === 'text').map((p) => p.text)).toEqual(['网页做好了：结果在上面的卡片里'])
  })
})

describe('reasoning stream', () => {
  it('renders thinking-only turns as one collapsed row with a duration, answer outside', () => {
    seq = 0
    const view = foldEvents([
      ev('message.user', { messageId: 'm1', text: '算一下' }),
      ev('task.reasoning', { messageId: 'a1', text: '先算 2 的 10 次方' }),
      ev('task.reasoning', { messageId: 'a1', text: '，等于 1024。' }),
      ev('task.reasoning_end', { messageId: 'a1', durationMs: 900 }),
      ev('task.token', { messageId: 'a1', text: '1024' }),
    ])
    const part = view.turns[0]!.parts.find((p) => p.kind === 'reasoning')
    expect(part).toMatchObject({ kind: 'reasoning', text: '先算 2 的 10 次方，等于 1024。', done: true })

    const content = toThreadMessages(view, false)[1]!.content as readonly { type: string; data?: { text?: string; done?: boolean; durationMs?: number }; text?: string }[]
    const reasoning = content.find((p) => p.type === 'data-reasoning')
    expect(reasoning?.data?.text).toBe('先算 2 的 10 次方，等于 1024。')
    expect(reasoning?.data?.done).toBe(true)
    expect(reasoningDuration(content[0])).toBeGreaterThan(0)
    expect(content.at(-1)).toMatchObject({ type: 'text', text: '1024' })
  })

  it('keeps thinking and tool calls in one live process group, in time order', () => {
    seq = 0
    const view = foldEvents([
      ev('message.user', { messageId: 'm1', text: '查一下' }),
      ev('task.status', { status: 'running' }),
      ev('task.reasoning', { messageId: 'a1', text: '先搜' }),
      ev('task.reasoning_end', { messageId: 'a1', durationMs: 500 }),
      ev('tool.call', { callId: 'c1', name: 'web.search', args: { query: '天气' } }),
      ev('tool.result', { callId: 'c1', ok: true, result: {} }),
      ev('task.reasoning', { messageId: 'a1', text: '再核对' }),
      ev('task.reasoning_end', { messageId: 'a1', durationMs: 300 }),
      ev('task.token', { messageId: 'a1', text: '查到了' }),
    ])
    const content = toThreadMessages(view, true)[1]!.content as readonly { type: string; data?: { parts: { kind: string }[]; steps: number; live?: boolean } }[]
    const process = content.find((p) => p.type === 'data-process')
    expect(process?.data?.parts.map((part) => part.kind)).toEqual(['reasoning', 'tool', 'reasoning'])
    expect(process?.data?.steps).toBe(1)
    expect(process?.data?.live).toBe(true)
    expect(content.at(-1)).toMatchObject({ type: 'text' })
    expect(view.markers.map((marker) => marker.kind)).toEqual(['user', 'tool'])
  })

  it('keeps a streamed reasoning part open until its end event', () => {
    seq = 0
    const view = foldEvents([
      ev('message.user', { messageId: 'm1', text: '算一下' }),
      ev('task.reasoning', { messageId: 'a1', text: '想想' }),
    ])
    const part = view.turns[0]!.parts.find((p) => p.kind === 'reasoning')
    expect(part).toMatchObject({ text: '想想', done: false })
  })

  it('keeps "seen" until the Agent writes, and tracks who is typing', () => {
    seq = 0
    const view = foldEvents([
      ev('message.user', { messageId: 'm1', text: '在吗' }),
      ev('message.seen', { messageId: 'm1', agentId: 'a1' }),
      ev('chat.typing', { userId: 'u1', hasText: true }),
      ev('chat.typing', { userId: 'u2', hasText: true }),
    ])
    expect(view.seen?.agentId).toBe('a1')
    expect(Object.keys(view.typing)).toEqual(['u1', 'u2'])

    const answered = foldEvents([
      ev('message.user', { messageId: 'm1', text: '在吗' }),
      ev('message.seen', { messageId: 'm1', agentId: 'a1' }),
      ev('task.token', { messageId: 'a1', text: '在' }),
      ev('chat.typing', { userId: 'u1', hasText: false }),
    ])
    expect(answered.seen).toBeNull()
    expect(Object.keys(answered.typing)).toEqual([])
  })
})

function reasoningDuration(part: { data?: { durationMs?: number } } | undefined): number {
  return part?.data?.durationMs ?? 0
}

