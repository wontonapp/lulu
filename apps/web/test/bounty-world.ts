/**
 * An in-memory stand-in for the bounty API, shaped like docs/api.md (悬赏).
 * It answers by role the way the server does: only the poster, the delivery's
 * taker and an admin get `items`; everyone else gets the list fields.
 */
import { vi } from 'vitest'

export interface Person { id: string; name: string }
export interface Item { id: string; name: string; mime: string; bytes: number; kind: string }
export interface Delivery {
  id: string
  taker: Person
  note: string
  status: 'submitted' | 'rejected' | 'best' | 'paid'
  rejectedReason: string | null
  best: boolean
  items: Item[]
  deliveredAt: string
}
export interface Statement { by: Person; role: 'poster' | 'taker'; text: string; at: string }
export interface Dispute {
  id: string
  bountyId: string
  deliveryId: string
  openedBy: Person & { role: 'poster' | 'taker' }
  statements: Statement[]
  status: 'open' | 'resolved'
  openedAt: string
  resolvedAt: string | null
  resolution: { outcome: 'taker' | 'poster' | 'half'; note: string; by: Person; at: string } | null
}
export interface BountyRow {
  id: string
  poster: Person
  title: string
  description: string
  reward: number
  desiredForm: string | null
  status: 'open' | 'settled' | 'cancelled' | 'expired' | 'disputed' | 'part_settled'
  deadlineAt: string
  autoSettleAt: string
  takers: string[]
  workedTaskId: Record<string, string>
  dispute: Dispute | null
  /** What the server lists once the bounty has ended. */
  payouts?: { to: Person | 'poster'; amount: number; reason: 'best' | 'participation' | 'refund' }[]
  createdAt: string
  updatedAt: string
  settledAt: string | null
}
export interface Source { kind: 'file' | 'page_version'; ref: string; name: string; mime: string; bytes: number; createdAt: string; group: 'task' | 'other_tasks' | 'pets' | 'pages'; taskId?: string; taskTitle?: string }
export interface Call { method: string; path: string; body: unknown }

export const POSTER: Person = { id: 'u1', name: '阿青' }
export const TAKER: Person = { id: 'u2', name: '小林' }
export const OTHER: Person = { id: 'u3', name: '阿吉' }
export const ADMIN: Person = { id: 'u9', name: '管理员甲' }

const AT = '2026-12-10T09:00:00.000Z'

export interface World {
  viewer: Person & { role: 'member' | 'admin' }
  bounties: Record<string, BountyRow>
  deliveries: Record<string, Delivery[]>
  sources: Source[]
  calls: Call[]
  /** Overrides: path prefix → [status, error code] answered instead of the usual reply. */
  fail: Record<string, [number, string]>
  nextId: number
  /** Page size for the deliveries and admin lists; unset answers everything at once. */
  pageSize?: number
  /** How many page images a document has. */
  docPages: number
  /** Body of a text item by item id. */
  texts: Record<string, string>
  /** Answer of `sources/preview` instead of the usual picture. */
  sourcePreview?: { previewUrl: string; mime: string }
  /** Paths of everything fetched for a preview, in order. */
  requested: string[]
}

export function bounty(patch: Partial<BountyRow> = {}): BountyRow {
  return {
    id: 'b1',
    poster: POSTER,
    title: '画一只骑车的猫',
    description: '要透明背景',
    reward: 80,
    desiredForm: 'PNG',
    status: 'open',
    deadlineAt: '2026-12-16T12:00:00.000Z',
    autoSettleAt: '2026-12-23T12:00:00.000Z',
    takers: [],
    workedTaskId: {},
    dispute: null,
    createdAt: AT,
    updatedAt: AT,
    settledAt: null,
    ...patch,
  }
}

export function delivery(patch: Partial<Delivery> = {}): Delivery {
  return {
    id: 'd1',
    taker: TAKER,
    note: '两个成品',
    status: 'submitted',
    rejectedReason: null,
    best: false,
    items: [
      { id: 'di1', name: 'cat.png', mime: 'image/png', bytes: 1000, kind: 'image' },
      { id: 'di2', name: 'game.zip', mime: 'application/zip', bytes: 2000, kind: 'file' },
    ],
    deliveredAt: AT,
    ...patch,
  }
}

export function world(patch: Partial<World> = {}): World {
  return {
    viewer: { ...POSTER, role: 'member' },
    bounties: {},
    deliveries: {},
    sources: [
      { kind: 'file', ref: 'deliverable:1', name: 'cat.png', mime: 'image/png', bytes: 1000, createdAt: AT, group: 'task', taskId: 't1', taskTitle: '画猫' },
      { kind: 'file', ref: 'deliverable:2', name: 'sketch.png', mime: 'image/png', bytes: 1000, createdAt: AT, group: 'other_tasks', taskId: 't2', taskTitle: '别的' },
      { kind: 'page_version', ref: 'pg1@3', name: '第 3 版', mime: 'text/html', bytes: 2400, createdAt: AT, group: 'pages' },
    ],
    calls: [],
    fail: {},
    nextId: 1,
    docPages: 3,
    texts: {},
    requested: [],
    ...patch,
  }
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const failure = (status: number, code: string): Response => json({ error: { code, message: code } }, status)

/** `forAdmin`: the admin read never passes a viewer, so `my` is always empty. */
function view(w: World, row: BountyRow, withPayouts = false, forAdmin = false) {
  const me = forAdmin ? '' : w.viewer.id
  const list = w.deliveries[row.id] ?? []
  return {
    id: row.id, poster: row.poster, title: row.title, description: row.description, reward: row.reward, desiredForm: row.desiredForm,
    status: row.status, deadlineAt: row.deadlineAt, autoSettleAt: row.autoSettleAt, takers: row.takers.length, deliveries: list.length,
    my: { taken: row.takers.includes(me), workedTaskId: row.workedTaskId[me] ?? null, delivered: list.some((one) => one.taker.id === me) },
    dispute: row.dispute, ...(withPayouts ? { payouts: ['settled', 'part_settled', 'cancelled', 'expired'].includes(row.status) ? (row.payouts ?? []) : [] } : {}), createdAt: row.createdAt, updatedAt: row.updatedAt, settledAt: row.settledAt,
  }
}

function viewDelivery(w: World, row: BountyRow, one: Delivery) {
  const base = { id: one.id, taker: one.taker, status: one.status, deliveredAt: one.deliveredAt, itemsCount: one.items.length }
  const privileged = w.viewer.id === row.poster.id || w.viewer.id === one.taker.id || (w.viewer.role === 'admin' && row.status !== 'open')
  return privileged ? { ...base, note: one.note, rejectedReason: one.rejectedReason, best: one.best, items: one.items } : base
}

/**
 * The taker side gets all of the reward (half of it, rounded up, after a split ruling); of that the
 * other suitable deliveries share 20% and the winner keeps the rest. Only a ruling for the poster or a
 * split sends anything back to the poster.
 */
function payoutsFor(row: BountyRow, winner: Delivery | undefined, outcome: 'best' | 'taker' | 'poster' | 'half', others: Person[] = []) {
  if (outcome === 'poster' || !winner) return [{ to: 'poster', amount: row.reward, reason: 'refund' }]
  const total = outcome === 'half' ? Math.ceil(row.reward / 2) : row.reward
  const each = others.length === 0 ? 0 : Math.floor((total * 20) / (100 * others.length))
  return [
    { to: winner.taker, amount: total - each * others.length, reason: 'best' },
    ...others.map((to) => ({ to, amount: each, reason: 'participation' })),
    ...(outcome === 'half' ? [{ to: 'poster', amount: row.reward - total, reason: 'refund' }] : []),
  ]
}

const suitableOthers = (w: World, row: BountyRow, winner: Delivery | undefined): Person[] =>
  (w.deliveries[row.id] ?? []).filter((one) => one !== winner && one.status !== 'rejected').map((one) => one.taker)

/** What a source becomes inside a delivery: the real name, type and size, and the kind the server derives from the type. */
function itemOfSource(w: World, picked: { kind: string; ref: string }): Omit<Item, 'id'> {
  const source = w.sources.find((one) => one.ref === picked.ref)
  const mime = source?.mime ?? 'application/octet-stream'
  const kind = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime === 'text/html' || source?.kind === 'page_version' ? 'page' : 'file'
  return { name: source?.name ?? picked.ref, mime, bytes: source?.bytes ?? 0, kind }
}

/** Replaces `fetch` with this world; returns the spy so a test can read the calls. */
export function install(w: World): void {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(typeof input === 'object' && 'url' in input ? input.url : input), 'http://x')
    const path = url.pathname
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    if (method !== 'GET' || path.startsWith('/api/bounties') || path.startsWith('/api/admin/bounties')) w.calls.push({ method, path: path + url.search, body })
    for (const [prefix, [status, code]] of Object.entries(w.fail)) if (`${method} ${path}`.startsWith(prefix)) return failure(status, code)

    if (path === '/api/auth/me') return json({ user: { id: w.viewer.id, username: w.viewer.id, displayName: w.viewer.name, role: w.viewer.role } })
    if (path === '/api/preview-origin') return json({ origin: null })

    if (path === '/api/bounties' && method === 'GET') {
      const tab = url.searchParams.get('tab')
      const rows = Object.values(w.bounties).filter((row) => tab === 'open' ? row.status === 'open' : tab === 'posted' ? row.poster.id === w.viewer.id : row.takers.includes(w.viewer.id))
      return json({ bounties: rows.map((row) => view(w, row)), nextCursor: null })
    }
    if (path === '/api/bounties' && method === 'POST') {
      const input = body as { title: string; description: string; reward: number; days?: number; desiredForm?: string }
      const id = `b${w.nextId++}`
      const row = bounty({ id, poster: { id: w.viewer.id, name: w.viewer.name }, title: input.title, description: input.description, reward: input.reward, desiredForm: input.desiredForm ?? null })
      w.bounties[id] = row
      return json({ bounty: view(w, row) }, 201)
    }
    if (path === '/api/admin/bounties' && method === 'GET') {
      const all = Object.values(w.bounties).filter((row) => row.status === 'disputed')
      const from = Number(url.searchParams.get('cursor') ?? 0)
      const rows = w.pageSize ? all.slice(from, from + w.pageSize) : all
      const more = w.pageSize && from + w.pageSize < all.length ? String(from + w.pageSize) : null
      return json({ nextCursor: more, bounties: rows.map((row) => ({ id: row.id, title: row.title, description: row.description, reward: row.reward, poster: row.poster, openedAt: row.dispute?.openedAt, waitingDays: 2, dispute: { id: row.dispute?.id, deliveryId: row.dispute?.deliveryId, openedBy: row.dispute?.openedBy, statement: row.dispute?.statements[0]?.text } })) })
    }

    if (/^\/api\/deliverables\/id\/[^/]+\/preview$/.test(path)) {
      w.requested.push(path + url.search)
      return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200, headers: { 'content-type': 'application/pdf' } })
    }
    const itemPath = /^\/api\/bounties\/[^/]+\/deliveries\/[^/]+\/items\/([^/]+)$/.exec(path)
    if (itemPath) {
      w.requested.push(path + url.search)
      const text = w.texts[itemPath[1]!]
      const mime = Object.values(w.deliveries).flat().flatMap((one) => one.items).find((item) => item.id === itemPath[1])?.mime ?? 'text/plain'
      if (text !== undefined) {
        // Only plain text, pictures and PDF are inline; the rest is an attachment the browser would save.
        const inline = mime === 'text/plain'
        return new Response(text, { status: 200, headers: { 'content-type': mime, ...(inline ? {} : { 'content-disposition': 'attachment' }) } })
      }
      // The item route only says how many pages there are, never which one it sent.
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'content-type': 'image/png', 'x-page-count': String(w.docPages) } })
    }
    const admin = /^\/api\/admin\/bounties\/([^/]+)(\/resolve)?$/.exec(path)
    if (admin) {
      const row = w.bounties[admin[1]!]
      if (!row?.dispute) return failure(404, 'not_found')
      if (admin[2] && method === 'POST') {
        const input = body as { outcome: 'taker' | 'poster' | 'half'; note: string }
        const winner = (w.deliveries[row.id] ?? []).find((one) => one.id === row.dispute!.deliveryId)
        row.status = input.outcome === 'taker' ? 'settled' : input.outcome === 'poster' ? 'cancelled' : 'part_settled'
        row.dispute = { ...row.dispute, status: 'resolved', resolvedAt: AT, resolution: { outcome: input.outcome, note: input.note, by: ADMIN, at: AT } }
        row.payouts = payoutsFor(row, winner, input.outcome, suitableOthers(w, row, winner)) as BountyRow['payouts']
        row.settledAt = AT
        if (winner && input.outcome !== 'poster') {
          winner.status = 'paid'
          winner.best = true
        }
        return json({ bounty: view(w, row), payouts: row.payouts })
      }
      const one = (w.deliveries[row.id] ?? []).find((entry) => entry.id === row.dispute!.deliveryId)!
      return json({ bounty: view(w, row, true, true), dispute: row.dispute, delivery: { ...viewDelivery(w, row, one), items: one.items } })
    }

    const match = /^\/api\/bounties\/([^/]+)(\/.*)?$/.exec(path)
    if (!match) return json({})
    const row = w.bounties[match[1]!]
    const rest = match[2] ?? ''
    if (!row) return failure(404, 'not_found')
    const me = w.viewer.id
    const list = (w.deliveries[row.id] ??= [])

    if (rest === '' && method === 'GET') return json({ bounty: view(w, row, true) })
    if (rest === '/deliveries' && method === 'GET') {
      const from = Number(url.searchParams.get('cursor') ?? 0)
      const part = w.pageSize ? list.slice(from, from + w.pageSize) : list
      return json({ deliveries: part.map((one) => viewDelivery(w, row, one)), nextCursor: w.pageSize && from + w.pageSize < list.length ? from + w.pageSize : null })
    }
    if (rest === '/take' && method === 'POST') {
      row.takers.push(me)
      return json({ bounty: view(w, row) })
    }
    if (rest === '/work' && method === 'POST') {
      row.workedTaskId[me] ??= `t_${row.id}`
      return json({ taskId: row.workedTaskId[me], taskUrl: `/t/${row.workedTaskId[me]}` })
    }
    if (rest === '/cancel' && method === 'POST') {
      row.status = 'cancelled'
      row.payouts = [{ to: 'poster', amount: row.reward, reason: 'refund' }]
      return json({ bounty: view(w, row, true) })
    }
    if (rest === '/sources' && method === 'GET') return json({ sources: w.sources, nextCursor: null })
    if (rest === '/sources/preview' && method === 'GET') {
      const ref = url.searchParams.get('ref') ?? ''
      const source = w.sources.find((one) => one.ref === ref)
      const mime = source?.mime ?? 'image/png'
      if (w.sourcePreview) return json({ ...w.sourcePreview, expiresAt: source?.kind === 'page_version' ? AT : null })
      if (mime === 'application/zip') return json({ previewUrl: null, expiresAt: null, mime })
      if (source?.kind === 'page_version') return json({ previewUrl: `/p/${encodeURIComponent(ref)}/index.html`, expiresAt: AT, mime })
      return json({ previewUrl: `/api/preview-of/${ref}`, expiresAt: null, mime })
    }
    if (rest === '/deliveries' && method === 'POST') {
      const input = body as { items: { kind: string; ref: string }[]; note?: string }
      const made = delivery({ id: `d${list.length + 1}`, taker: { id: me, name: w.viewer.name }, note: input.note ?? '', items: input.items.map((one, index) => ({ id: `di${index}`, ...itemOfSource(w, one) })) })
      list.push(made)
      return json({ delivery: viewDelivery(w, row, made) }, 201)
    }
    const one = /^\/deliveries\/([^/]+)(\/.*)?$/.exec(rest)
    if (one) {
      const target = list.find((entry) => entry.id === one[1])
      if (!target) return failure(404, 'not_found')
      const tail = one[2] ?? ''
      if (tail === '/preview' && method === 'GET') {
        // An admin may read a delivery only while the intervention is open.
        if (w.viewer.role === 'admin' && w.viewer.id !== row.poster.id && w.viewer.id !== target.taker.id && row.status !== 'disputed') return failure(403, 'forbidden')
        return json({ items: target.items.map((item) => {
          const kind = item.mime.startsWith('image/') ? 'image' : item.mime.startsWith('video/') ? 'video' : item.mime === 'text/html' || item.kind === 'page' ? 'page' : 'file'
          if (item.mime === 'application/zip') return { id: item.id, kind, previewUrl: null, expiresAt: null }
          // A page version is served by the preview gateway; any other file by the item route.
          const previewUrl = item.kind === 'page' ? `/p/${item.id}/index.html` : `/api/bounties/${row.id}/deliveries/${target.id}/items/${item.id}`
          return { id: item.id, kind, previewUrl, expiresAt: AT }
        }) })
      }
      if (tail === '/reject' && method === 'POST') {
        target.status = 'rejected'
        target.rejectedReason = (body as { reason: string }).reason
        return json({ delivery: viewDelivery(w, row, target) })
      }
      if (tail === '/dispute' && method === 'POST') {
        const asPoster = me === row.poster.id
        row.status = 'disputed'
        row.dispute = {
          id: 'q1', bountyId: row.id, deliveryId: target.id, openedBy: { id: me, name: w.viewer.name, role: asPoster ? 'poster' : 'taker' },
          statements: [{ by: { id: me, name: w.viewer.name }, role: asPoster ? 'poster' : 'taker', text: (body as { statement: string }).statement, at: AT }],
          status: 'open', openedAt: AT, resolvedAt: null, resolution: null,
        }
        return json({ dispute: row.dispute }, 201)
      }
      if (tail === '/download' && method === 'POST') return json({ url: '/api/download/x', expiresAt: AT })
    }
    if (rest === '/settle' && method === 'POST') {
      const target = list.find((entry) => entry.id === (body as { deliveryId: string }).deliveryId)
      if (!target) return failure(404, 'not_found')
      target.status = 'paid'
      target.best = true
      row.status = 'settled'
      row.payouts = payoutsFor(row, target, 'best', suitableOthers(w, row, target)) as BountyRow['payouts']
      row.settledAt = AT
      return json({ bounty: view(w, row), payouts: row.payouts })
    }
    if (rest === '/dispute/statement' && method === 'POST') {
      row.dispute!.statements.push({ by: { id: me, name: w.viewer.name }, role: me === row.poster.id ? 'poster' : 'taker', text: (body as { statement: string }).statement, at: AT })
      return json({ dispute: row.dispute })
    }
    return json({})
  }))
}
