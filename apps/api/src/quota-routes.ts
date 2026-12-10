import type { FastifyInstance } from 'fastify'

import type { SessionUser } from './auth.js'
import type { Accounts } from './auth.js'
import type { Db } from './db.js'
import { HttpError } from './tasks.js'
import { QUOTA_PERIODS, parseLimits, periodLabel, presetText, writeDayRule, type QuotaPeriod, type QuotaService, type UsageLimit } from './quota.js'

const MAX_RULES = 2_000

function timezoneOf(userId: string, db: Db): string {
  return db.user(userId)?.pref_timezone || 'Asia/Shanghai'
}

export async function quotaRoutes(app: FastifyInstance, options: { db: Db; quota: QuotaService; auth: Accounts }): Promise<void> {
  const { db, quota, auth } = options
  const owner = async (headers: Record<string, string | string[] | undefined>): Promise<SessionUser> => {
    const user = await auth.browserUser(headers)
    if (!user) throw new HttpError(403, 'owner_session_only', '上限只能由主人本人在浏览器里改')
    return user
  }

  app.get('/api/agent/limits', async (request) => {
    const user = await owner(request.headers)
    const zone = timezoneOf(user.id, db)
    const rules = quota.rules(user.id)
    const friendBook = db.contactsOf(user.id, ['accepted']).map((row) => db.user(row.friend_id)).filter((row) => row !== undefined)
    const groupBook = db.listGroups(user.id).map((row) => row.group)
    const labelOf = (rule: (typeof rules)[number]): string => {
      if (rule.scope === 'all') return '总共'
      if (rule.scope === 'friends') return '所有好友'
      if (rule.scope === 'groups') return '所有群'
      if (rule.scope === 'friend') {
        const peer = friendBook.find((row) => row.display_name === rule.name || row.username === rule.name || row.id === rule.name)
        return peer ? peer.display_name.trim() || peer.username : rule.name
      }
      return groupBook.find((row) => row.name === rule.name || row.id === rule.name)?.name ?? rule.name
    }
    const dayRule: UsageLimit = { scope: 'all', key: 'all', name: '总共', points: 0, period: 'day', action: 'remind', line: 0 }
    const usedPoints = quota.state(user.id, dayRule, zone, Date.now()).used
    const checks = rules.map((rule) => {
      const peer = rule.scope === 'friend' ? friendBook.find((row) => row.display_name === rule.name || row.username === rule.name || row.id === rule.name) : undefined
      const group = rule.scope === 'group' ? groupBook.find((row) => row.name === rule.name || row.id === rule.name) : undefined
      const chat = rule.scope === 'friend'
        ? { kind: 'friend' as const, id: peer?.id ?? '', name: peer?.display_name || peer?.username || rule.name }
        : rule.scope === 'group'
          ? { kind: 'group' as const, id: group?.id ?? '', name: group?.name ?? rule.name }
          : rule.scope === 'friends'
            ? { kind: 'friend' as const, id: '', name: '' }
            : rule.scope === 'groups'
              ? { kind: 'group' as const, id: '', name: '' }
              : undefined
      return { rule, check: quota.state(user.id, rule, zone, Date.now(), chat) }
    })
    return {
      text: quota.text(user.id),
      rules,
      tokensPerPoint: quota.tokensPerPoint,
      usedPoints,
      defaultGroupPoints: quota.defaultGroupPoints,
      presets: quota.presets.map((preset) => ({ ...preset, text: presetText(preset) })),
      checks: checks.map(({ rule, check }) => ({
        key: rule.key,
        label: labelOf(rule),
        points: rule.points,
        period: rule.period,
        periodLabel: periodLabel(rule.period),
        action: rule.action,
        limit: check.limit,
        used: check.used,
        estimated: check.estimated,
        grant: check.grant,
        resetsAt: new Date(check.resetsAt).toISOString(),
      })),
      changes: db.usageChanges(user.id).map((row) => ({
        before: row.before_text,
        after: row.after_text,
        userAgent: row.user_agent,
        at: new Date(row.created_at).toISOString(),
      })),
    }
  })

  app.put<{ Body: { text?: unknown; confirm?: unknown } }>('/api/agent/limits', async (request) => {
    const user = await owner(request.headers)
    const text = request.body?.text
    if (typeof text !== 'string') throw new HttpError(400, 'invalid_input', '缺少规则文本')
    if (text.length > MAX_RULES) throw new HttpError(400, 'invalid_input', `${MAX_RULES} 字以内`)
    const parsed = parseLimits(text)
    if (parsed.errors.length > 0) {
      throw new HttpError(400, 'invalid_input', parsed.errors.map((error) => `第 ${error.line} 处：${error.message}`).join('\n'))
    }
    const total = (rules: ReturnType<typeof parseLimits>['rules']) => rules.find((rule) => rule.key === 'all')?.points
    const before = total(parseLimits(quota.text(user.id)).rules)
    const after = total(parsed.rules)
    if ((after === undefined || (before !== undefined && after > before * 2)) && request.body?.confirm !== true) {
      return { needsConfirm: true, text, before, after }
    }
    quota.save(user.id, text, String(request.headers['user-agent'] ?? ''))
    return { saved: true, text: quota.text(user.id) }
  })
  /** Per-friend / per-group day cap from the usage page; writes the same line the group slider owns. */
  app.put<{ Body: { scope?: unknown; name?: unknown; points?: unknown } }>('/api/agent/limits/rule', async (request) => {
    const user = await owner(request.headers)
    const scope = request.body?.scope
    const name = request.body?.name
    if (scope !== 'friend' && scope !== 'group') throw new HttpError(400, 'invalid_input', '范围只能是好友或群')
    if (typeof name !== 'string' || name.trim() === '') throw new HttpError(400, 'invalid_input', '要写名字')
    const raw = request.body?.points
    if (raw !== null && (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0)) throw new HttpError(400, 'invalid_input', '点数要是正整数')
    let kind: '好友' | '群'
    let written: string
    if (scope === 'friend') {
      const peer = db.user(name.trim())
      if (!peer) throw new HttpError(404, 'not_found', '没有这个人')
      if (db.contact(user.id, peer.id)?.status !== 'accepted') throw new HttpError(400, 'invalid_input', '对方还不是好友')
      kind = '好友'
      written = peer.id
    } else {
      const group = db.groupById(name.trim()) ?? db.listGroups(user.id).map((row) => row.group).find((row) => row.name === name.trim())
      if (!group) throw new HttpError(404, 'not_found', '没有这个群')
      if (!db.groupMember(group.id, user.id)) throw new HttpError(403, 'forbidden', '加入这个群才能设上限')
      kind = '群'
      written = group.name
    }
    const next = writeDayRule(quota.text(user.id), kind, written, raw as number | null)
    const parsed = parseLimits(next)
    if (parsed.errors.length > 0) throw new HttpError(400, 'invalid_input', parsed.errors.map((error) => `第 ${error.line} 处：${error.message}`).join('\n'))
    quota.save(user.id, next, String(request.headers['user-agent'] ?? ''))
    return { text: quota.text(user.id) }
  })

  app.post<{ Body: { scope?: unknown; period?: unknown; points?: unknown } }>('/api/agent/limits/grant', async (request) => {
    const user = await owner(request.headers)
    const scope = typeof request.body?.scope === 'string' && request.body.scope !== '' ? request.body.scope : 'all'
    const period = request.body?.period
    if (typeof period !== 'string' || !QUOTA_PERIODS.includes(period as QuotaPeriod)) throw new HttpError(400, 'invalid_input', '周期只能是小时、天、周')
    const points = Number(request.body?.points)
    if (!Number.isSafeInteger(points) || points <= 0) throw new HttpError(400, 'invalid_input', '点数要是正整数')
    return { grant: quota.grant(user.id, scope, period as QuotaPeriod, points, timezoneOf(user.id, db), String(request.headers['user-agent'] ?? '')) }
  })
}
