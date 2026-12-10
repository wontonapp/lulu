import { afterEach, describe, expect, it, vi } from 'vitest'

import { Notifier } from '../src/notify.js'
import type { TaskRow } from '../src/db.js'

function task(id: string, title: string, kind: 'side' | 'task' = 'task'): TaskRow {
  return { id, user_id: 'u1', kind, title, prompt: title, status: 'done', agent_check: 0, error_message: null } as TaskRow
}

function build(): { notifier: Notifier; notifications: { title: string; body: string; target: unknown; kind: string }[]; wechat: { text: string; taskId: string | null }[]; cards: { taskId: string | null; text: string; type: string }[]; summaries: Map<string, string>; asks: Map<string, string> } {
  const notifications: { title: string; body: string; target: unknown; kind: string }[] = []
  const wechat: { text: string; taskId: string | null }[] = []
  const cards: { taskId: string | null; text: string; type: string }[] = []
  const summaries = new Map<string, string>()
  const asks = new Map<string, string>()
  const rows = new Map<string, TaskRow>()
  const db = {
    open: true,
    agent: () => ({ name: '橘子' }),
    task: (id: string) => rows.get(id),
    lastRenderableAssistant: (id: string) => ({ text: summaries.get(id) ?? '做完了' }),
    lastAskBubble: (id: string) => (asks.has(id) ? { text: asks.get(id) } : undefined),
    user: () => ({ notify_webhook: null }),
    addNotification: (input: { title: string; body: string; target: unknown; kind: string }) => notifications.push(input),
    ensureMainTask: () => ({ id: 'main' }),
    createRound: () => undefined,
    createNoticeRound: () => undefined,
    finishRound: () => undefined,
    addBubble: () => undefined,
    indexBubble: () => undefined,
  }
  const notifier = new Notifier({
    config: { appPublicOrigin: 'https://z.example', previewPublicOrigin: 'https://z.example' } as never,
    db: db as never,
    wechat: { notify: (_user: string, taskId: string | null, _kind: string, title: string, body: string) => wechat.push({ text: `${title}\n${body}`, taskId }) } as never,
    onCard: (taskId: string, _roundId: string, _bubbleId: string, text: string, type: string) => cards.push({ taskId, text, type }),
  })
  return { notifier, notifications, wechat, cards, summaries, asks }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('finish notices', () => {
  it('merges three finishes inside the window into one card and one push', () => {
    vi.useFakeTimers()
    const { notifier, notifications, wechat, cards } = build()
    for (const [id, title] of [['a', '甲'], ['b', '乙'], ['c', '丙']] as const) {
      notifier.addDetail(id, { deliverables: [{ id: `d-${id}`, name: `${title}.txt`, size: 1, mime: 'text/plain' }], pages: [] })
      notifier.notifyTask(task(id, title), 'done')
    }
    vi.advanceTimersByTime(20_000)
    expect(notifications).toHaveLength(1)
    expect(notifications[0]!.target).toEqual({ type: 'main' })
    expect(notifications[0]!.title).toContain('3')
    expect(notifications[0]!.title).not.toContain('噜噜：')
    for (const title of ['甲', '乙', '丙']) expect(notifications[0]!.body).toContain(title)
    const textCards = cards.filter((row) => row.type === 'text')
    expect(textCards).toHaveLength(1)
    expect(textCards[0]!.taskId).toBe('main')
    for (const title of ['甲', '乙', '丙']) expect(textCards[0]!.text).toContain(title)
  })

  it('leaves main and other kinds immediate', () => {
    const { notifier, notifications, cards, wechat } = build()
    notifier.notifyTask({ ...task('m', '主对话'), kind: 'main' }, 'done')
    expect(notifications).toHaveLength(1)
    expect(cards).toHaveLength(0)
    expect(wechat).toHaveLength(0)
  })

  it('keeps cobuild wording and kind, and never pushes it to WeChat', () => {
    const { notifier, notifications, wechat } = build()
    notifier.notifyTask({ ...task('c', '共建'), kind: 'cobuild' }, 'failed')
    expect(notifications[0]!.title).toContain('共建')
    expect(notifications[0]!.title).not.toContain('没做成')
    expect(notifications[0]!.body).toBeTruthy()
    expect(wechat).toHaveLength(0)
  })

  it('does not notify a main turn while the owner is looking', () => {
    const { notifier, notifications, cards } = build()
    notifier.notifyTask({ ...task('m', '主对话'), kind: 'main' }, 'done', true)
    expect(notifications).toHaveLength(0)
    expect(cards).toHaveLength(0)
  })

  it('uses the first twenty prompt characters when the title is the default', () => {
    vi.useFakeTimers()
    const { notifier, notifications } = build()
    notifier.notifyTask({ ...task('s', '临时会话'), kind: 'side', prompt: '把这段很长的提示词截成前二十个字用' }, 'done')
    vi.advanceTimersByTime(20_000)
    expect(notifications[0]!.title).toContain('把这段很长的提示词截成前二十')
    expect(notifications[0]!.title).not.toContain('临时会话')
  })

  it('sends again after twenty quiet seconds', () => {
    vi.useFakeTimers()
    const { notifier, notifications } = build()
    notifier.notifyTask(task('a', '甲'), 'done')
    vi.advanceTimersByTime(20_000)
    notifier.notifyTask(task('b', '乙'), 'done')
    vi.advanceTimersByTime(20_000)
    expect(notifications).toHaveLength(2)
  })

  it('never waits longer than two minutes from the first item', () => {
    vi.useFakeTimers()
    const { notifier, notifications } = build()
    notifier.notifyTask(task('a', '甲'), 'done')
    for (let every = 0; every < 6; every += 1) {
      vi.advanceTimersByTime(19_000)
      notifier.notifyTask(task(`x${every}`, '续'), 'done')
    }
    vi.advanceTimersByTime(6_000)
    expect(notifications).toHaveLength(1)
    expect(notifications[0]!.title).toContain('7')
  })

  it('merges consecutive failures with the same reason and splits different ones', () => {
    vi.useFakeTimers()
    const { notifier, notifications } = build()
    for (const id of ['a', 'b', 'c']) notifier.notifyTask({ ...task(id, id), error_category: id === 'c' ? 'upstream' : 'tool_failed' } as TaskRow, 'failed')
    vi.advanceTimersByTime(20_000)
    expect(notifications).toHaveLength(2)
    expect(notifications.find((row) => row.title.includes('2'))).toBeTruthy()
  })

  it('does not add a main card for a side chat with no output', () => {
    vi.useFakeTimers()
    const { notifier, cards, wechat } = build()
    notifier.notifyTask({ ...task('s', '闲聊'), kind: 'side' }, 'done')
    vi.advanceTimersByTime(20_000)
    expect(cards).toHaveLength(0)
    expect(wechat).toHaveLength(1)
    notifier.notifyTask({ ...task('s2', '看着闲聊'), kind: 'side' }, 'done', true)
    vi.advanceTimersByTime(20_000)
    expect(cards).toHaveLength(0)
    expect(wechat).toHaveLength(1)
  })

  it('pushes a task again after a later completion', () => {
    vi.useFakeTimers()
    const { notifier, wechat } = build()
    notifier.notifyTask(task('card', '卡'), 'done')
    vi.advanceTimersByTime(20_000)
    notifier.notifyTask(task('card', '卡'), 'done')
    vi.advanceTimersByTime(20_000)
    expect(wechat).toHaveLength(2)
  })

  it('keeps three rounds of one side chat in a single reminder', () => {
    vi.useFakeTimers()
    const { notifier, notifications, cards } = build()
    for (let index = 0; index < 3; index += 1) {
      notifier.addDetail('s', { deliverables: [{ id: `d${index}`, name: `文件${index}`, size: 1, mime: 'text/plain' }], pages: [] })
      notifier.notifyTask({ ...task('s', '贪吃蛇'), kind: 'side' }, 'done')
    }
    vi.advanceTimersByTime(20_000)
    expect(notifications).toHaveLength(1)
    expect(cards.filter((row) => row.type === 'text')).toHaveLength(1)
    expect(cards.find((row) => row.type === 'text')!.text).not.toContain('做好了')
  })

  it('caps the list and still says the full count', () => {
    vi.useFakeTimers()
    const { notifier, notifications } = build()
    for (let index = 0; index < 12; index += 1) notifier.notifyTask(task(`t${index}`, `题${index}`), 'done')
    vi.advanceTimersByTime(20_000)
    expect(notifications[0]!.body).toContain('等共 12 件')
    expect(notifications[0]!.body).not.toContain('题11')
  })

  it('keeps the reason on a single failure', () => {
    vi.useFakeTimers()
    const { notifier, notifications } = build()
    notifier.notifyTask({ ...task('f', '失败'), error_message: '上游超时三十秒' } as TaskRow, 'failed')
    vi.advanceTimersByTime(20_000)
    expect(notifications[0]!.kind).toBe('task_failed')
    expect(notifications[0]!.body).toContain('上游超时三十秒')
  })

  it('keeps two users in separate batches', () => {
    vi.useFakeTimers()
    const { notifier, notifications } = build()
    notifier.notifyTask(task('a', '甲'), 'done')
    notifier.notifyTask({ ...task('b', '乙'), user_id: 'u2' }, 'done')
    vi.advanceTimersByTime(20_000)
    expect(notifications).toHaveLength(2)
    expect(notifications.map((row) => row.title)).toEqual(expect.arrayContaining([expect.stringContaining('甲'), expect.stringContaining('乙')]))
  })

  it('keeps failures apart from finishes', () => {
    vi.useFakeTimers()
    const { notifier, notifications } = build()
    notifier.notifyTask(task('a', '甲'), 'done')
    notifier.notifyTask(task('b', '乙'), 'failed')
    vi.advanceTimersByTime(20_000)
    expect(notifications).toHaveLength(2)
    expect(notifications.find((row) => row.title.includes('甲'))).toBeTruthy()
    expect(notifications.find((row) => row.title.includes('乙'))).toBeTruthy()
    expect(notifications.map((row) => row.title).join('\n')).not.toContain('做好了')
  })

  it('does not push while the owner is looking at the side chat', () => {
    vi.useFakeTimers()
    const { notifier, notifications, cards, wechat } = build()
    notifier.addDetail('s', { deliverables: [{ id: 'd', name: '成品.txt', size: 1, mime: 'text/plain' }], pages: [] })
    notifier.notifyTask({ ...task('s', '看着'), kind: 'side' }, 'done', true)
    vi.advanceTimersByTime(20_000)
    expect(notifications).toHaveLength(0)
    expect(wechat).toHaveLength(0)
    expect(cards.filter((row) => row.type === 'text')).toHaveLength(1)
    expect(cards.find((row) => row.type === 'text')!.text).toContain('/side/s')
  })

  it('pushes a waiting question at once without joining the finish batch', () => {
    vi.useFakeTimers()
    const { notifier, notifications } = build()
    notifier.notifyTask(task('a', '甲'), 'done')
    notifier.notifyTask(task('b', '乙'), 'waiting_user')
    expect(notifications).toHaveLength(1)
    expect(notifications[0]!.title).toContain('乙')
    expect(notifications[0]!.body).toContain('等你回一句')
    vi.advanceTimersByTime(20_000)
    expect(notifications).toHaveLength(2)
  })
})
describe('notice tone', () => {
  it('carries each card conclusion and drops the name prefix from a merged push', () => {
    vi.useFakeTimers()
    const { notifier, notifications, summaries } = build()
    summaries.set('a', '杭州坐高铁更划算')
    summaries.set('b', '成都往返机票 980 左右')
    summaries.set('c', '厦门酒店紧')
    for (const [id, title] of [['a', '查杭州'], ['b', '查成都'], ['c', '查厦门']] as const) notifier.notifyTask(task(id, title), 'done')
    vi.advanceTimersByTime(20_000)
    expect(notifications).toHaveLength(1)
    for (const line of ['杭州坐高铁更划算', '成都往返机票 980 左右', '厦门酒店紧']) expect(notifications[0]!.body).toContain(line)
    expect(notifications[0]!.title).not.toContain('橘子：')
  })

  it('puts the question itself into a waiting reminder', () => {
    const { notifier, notifications, asks } = build()
    asks.set('a', '导成 PDF 还是 Word？')
    notifier.notifyTask(task('a', '月度总结'), 'waiting_user')
    expect(notifications).toHaveLength(1)
    expect(notifications[0]!.body).toContain('导成 PDF 还是 Word？')
    expect(notifications[0]!.body).not.toBe('噜噜提了一个问题，回答后继续。')
    expect(notifications[0]!.title).toContain('月度总结')
  })

  it('lets the heartbeat line be the title instead of a name banner', () => {
    const { notifier, notifications } = build()
    notifier.notifyHeartbeat(task('h', '心跳'), '昨晚的周报没跑完，要我重跑吗？', 'k1')
    expect(notifications[0]!.title).not.toContain('橘子：')
    expect(notifications[0]!.title).toContain('周报没跑完')
    expect(notifications[0]!.body).toContain('要我重跑吗')
  })

  it('drops the scheduled shell and the trailing pointer', () => {
    const { notifier, notifications, summaries } = build()
    summaries.set('s', '重点就两条，回网页看全文')
    notifier.notifyScheduledTask({ ...task('s', '行业早报'), status: 'done' } as TaskRow, 'sch1', '行业早报')
    expect(notifications[0]!.title).not.toContain('定时跑完了')
    expect(notifications[0]!.body).toContain('重点就两条')
    expect(notifications[0]!.body).not.toContain('点开看完整结果')
  })

  it('keeps the failure reason without the shell', () => {
    vi.useFakeTimers()
    const { notifier, notifications } = build()
    notifier.notifyTask({ ...task('f', '周报'), error_message: '网络超时' } as TaskRow, 'failed')
    vi.advanceTimersByTime(20_000)
    expect(notifications[0]!.body).toContain('网络超时')
    expect(notifications[0]!.title).not.toContain('橘子：')
  })

  it('hides a secret-like conclusion and failure reason', () => {
    vi.useFakeTimers()
    const first = build()
    first.summaries.set('a', '令牌 sk-abcdefgh12345678 记一下')
    first.notifier.notifyTask(task('a', '甲'), 'done')
    vi.advanceTimersByTime(20_000)
    expect(first.notifications[0]!.body).toContain('已隐藏')
    expect(first.notifications[0]!.body).not.toContain('sk-abcdefgh')

    vi.useFakeTimers()
    const second = build()
    second.notifier.notifyTask({ ...task('b', '乙'), error_message: '上游说 token=ghp_abcdefgh12345678 不对' } as TaskRow, 'failed')
    vi.advanceTimersByTime(20_000)
    expect(second.notifications[0]!.body).toContain('已隐藏')
    expect(second.notifications[0]!.body).not.toContain('ghp_abcdefgh')
  })

  it('hides a secret that straddles the truncation point', () => {
    vi.useFakeTimers()
    const { notifier, notifications, summaries } = build()
    summaries.set('a', `${'x'.repeat(173)} sk-abcdefgh12345`)
    notifier.notifyTask(task('a', '甲'), 'done')
    vi.advanceTimersByTime(20_000)
    expect(notifications[0]!.body).toContain('已隐藏')
    expect(notifications[0]!.body).not.toContain('sk-')
  })

  it('does not settle on a fence or a rule as the conclusion', () => {
    vi.useFakeTimers()
    const { notifier, notifications, summaries } = build()
    summaries.set('a', '挪上去了\n```')
    summaries.set('b', '挪上去了\n---')
    for (const id of ['a', 'b']) notifier.notifyTask(task(id, id), 'done')
    vi.advanceTimersByTime(20_000)
    expect(notifications[0]!.body).toContain('挪上去了')
    expect(notifications[0]!.body).not.toContain('```')
    expect(notifications[0]!.body).not.toContain('---')
  })

  it('ignores friend and group tasks even when called directly', () => {
    vi.useFakeTimers()
    const { notifier, notifications } = build()
    for (const id of ['f', 'g']) notifier.notifyTask({ ...task(id, id), kind: id === 'f' ? 'friend' : 'group' } as TaskRow, 'done')
    vi.advanceTimersByTime(20_000)
    expect(notifications).toHaveLength(0)
  })

  it('falls back when the newest ask has no text', () => {
    const { notifier, notifications, asks } = build()
    asks.set('a', '')
    notifier.notifyTask(task('a', '甲'), 'waiting_user')
    expect(notifications[0]!.body).toContain('等你回一句')
  })
})

