import type { MessageReactionView } from '@cellar/shared'
import { useInfiniteQuery } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { dedupeBubbles } from '@/lib/bubbles'

import { parseCard, type Bubble, type DeliveryState, type Round, type RoundProcess, type RoundUser } from './model'

interface WireBubble {
  id: string
  roundId: string
  type: 'text' | 'deliverable' | 'page' | 'file' | 'ask' | 'owner_ask'
  text: string | null
  deliverableId?: string
  deliverable?: { id?: string; name: string; size: number; mime: string; path: string }
  deliverableSize?: number
  deliverableMime?: string
  pageId?: string
  filePath?: string
  questionId?: string
  card?: unknown
  channel?: string
  delivery?: DeliveryState
  createdAt: string
}

/** Quick replies only live in the newest round; older ones stay as answered. */
function expireQuicks(rounds: Round[], keepLast: boolean): Round[] {
  rounds.forEach((round, index) => {
    if (keepLast && index === rounds.length - 1) return
    for (const bubble of round.bubbles) if ((bubble.kind === 'text' || bubble.kind === 'ask') && bubble.card?.kind === 'quick') bubble.expired = true
  })
  return rounds
}

function bubbleFromWire(bubble: WireBubble, refTaskId?: string | null): Bubble {
  const card = parseCard(bubble.card)
  const extra = { ...(bubble.channel ? { channel: bubble.channel } : {}), ...(bubble.delivery ? { delivery: bubble.delivery } : {}) }
  if (bubble.type === 'text') {
    return refTaskId
      ? { kind: 'notice', id: bubble.id, text: bubble.text ?? '', refTaskId, ...extra }
      : { kind: 'text', id: bubble.id, text: bubble.text ?? '', ...(card ? { card } : {}), ...extra }
  }
  if (bubble.type === 'ask') return { kind: 'ask', id: bubble.id, questionId: bubble.questionId ?? bubble.id, question: bubble.text ?? '', ...(card ? { card } : {}), ...extra }
  if (bubble.type === 'owner_ask') return { kind: 'owner_ask', id: bubble.id, requestId: bubble.questionId ?? bubble.id, question: bubble.text ?? '', ...extra }
  if (bubble.type === 'file') {
    const path = bubble.filePath ?? ''
    return { kind: 'file', path, name: path.split('/').pop() || '文件', size: 0, mime: '', ...extra }
  }
  if (bubble.type === 'deliverable') {
    const text = bubble.text ?? ''
    if (!bubble.deliverableId) {
      const failed = text.startsWith('没画成｜') || text.startsWith('没画完｜')
      return { id: bubble.id, kind: 'image', imageId: bubble.id, prompt: text.replace(/^(正在画|没画成|没画完)｜/, ''), count: 1, status: failed ? 'failed' : 'queued', images: [], ...(failed ? { error: text.replace(/^(没画成|没画完)｜/, '') } : {}), ...extra }
    }
    const deliverable = { id: bubble.deliverableId, name: bubble.deliverable?.name ?? (text || '文件'), path: bubble.deliverable?.path ?? '', size: bubble.deliverable?.size ?? bubble.deliverableSize ?? 0, mime: bubble.deliverable?.mime ?? bubble.deliverableMime ?? '' }
    if (deliverable.mime.startsWith('image/')) return { id: bubble.id, kind: 'image', imageId: bubble.id, prompt: '', count: 1, status: 'running', done: 1, images: [deliverable], ...extra }
    return { id: bubble.id, kind: 'deliverable', deliverable, ...extra }
  }
  return { kind: 'page', page: { id: bubble.pageId ?? '', title: bubble.text ?? '网页', version: 1, kind: 'page' }, ...extra }
}

export interface WireRound {
  round: { id: string; status: 'running' | 'done' | 'failed' | 'cancelled'; startedAt: string; finishedAt: string | null; summary: { tools: number; durationMs: number; ok: boolean; error?: string; category?: string } | null; refTaskId?: string | null }
  delivery?: DeliveryState
  bubbles: WireBubble[]
}

interface WireMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  attachments?: string[]
  reactions?: MessageReactionView[]
  clientId?: string | null
  senderId?: string | null
  read?: boolean
  seq?: number
  originChannel?: string | null
  createdAt: string
}

/**
 * History and the live fold can both carry the same round. Live wins for the
 * line, but reactions from both sides survive, newest per lulu.
 */
export function mergeRoundUser(old: RoundUser | null | undefined, live: RoundUser | null | undefined): RoundUser | null {
  if (!live) return old ?? null
  if (!old) return live
  const reactions = new Map(old.reactions.map((reaction) => [reaction.agent.userId, reaction]))
  for (const reaction of live.reactions) reactions.set(reaction.agent.userId, reaction)
  return { ...old, ...live, read: old.read === true || live.read === true, reactions: [...reactions.values()] }
}

/** Wire history into the round model; a page fetched for the unread jump lands here too. */
export function historyRounds(rounds: WireRound[], messages: WireMessage[] | undefined): Round[] {
  const users = new Map((messages ?? []).filter((message) => message.role === 'user').map((message) => [message.id, message]))
  const built = rounds
    .map(({ round, bubbles, delivery }): Round => {
      const user = users.get(round.id)
      const process: RoundProcess | null = round.summary
        ? {
            steps: round.summary.error ? [{ key: 'failure', text: round.summary.error, tone: 'fail' }] : [],
            tools: Array.from({ length: round.summary.tools }, () => ({ category: 'file' as const })),
            durationMs: round.summary.durationMs,
            failed: !round.summary.ok,
            running: false,
          }
        : null
      return {
        id: round.id,
        at: round.startedAt,
        finishedAt: round.finishedAt,
        category: round.summary?.category ?? null,
        error: round.summary?.error ?? null,
        status: round.status === 'cancelled' ? 'cancelled' : round.status === 'failed' ? 'failed' : round.status === 'running' ? 'running' : 'done',
        user: user ? { id: user.id ?? round.id, text: user.text, attachments: user.attachments ?? [], reactions: user.reactions ?? [], at: user.createdAt, ...(user.clientId ? { clientId: user.clientId } : {}), ...(user.senderId ? { senderId: user.senderId } : {}), ...(typeof user.seq === 'number' ? { messageSeq: user.seq } : {}), ...(user.originChannel ? { originChannel: user.originChannel } : {}), read: user.read === true } : null,
        process,
        ...(delivery ? { delivery } : {}),
        bubbles: dedupeBubbles(bubbles.map((bubble) => bubbleFromWire(bubble, round.refTaskId))),
        tasks: [],
      }
    })
    .sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))
  return expireQuicks(built, true)
}


interface WireUser {
  id?: string
  text: string
  attachments?: string[]
  reactions?: MessageReactionView[]
  clientId?: string | null
  senderId?: string | null
  read?: boolean
  seq?: number
  originChannel?: string | null
  createdAt: string
}

interface WirePage {
  liveFrom: number
  lastSeq: number
  nextBefore: number | null
  rounds: WireRound[]
}

interface HistoryPage {
  liveFrom: number
  lastSeq: number
  nextBefore: number | null
  rounds: Round[]
}

/**
 * Older rounds come from the durable round table; events only carry the live
 * suffix. The newest page also says where that suffix starts (`liveFrom`).
 */
export function useRoundHistory(taskId: string | null, enabled = true) {
  return useInfiniteQuery({
    queryKey: ['round-history', taskId],
    enabled: !!taskId && enabled,
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last: HistoryPage) => last.nextBefore ?? undefined,
    queryFn: async ({ pageParam }) => {
      const history = await api<WirePage>(`/api/tasks/${encodeURIComponent(taskId!)}/history?limit=30${pageParam == null ? '' : `&before=${pageParam}`}`)
      const built = history.rounds.map(({ round, bubbles, user, delivery }: WireRound & { user?: WireUser | null }): Round => {
          const userRow = user ?? null
          const process: RoundProcess | null = round.summary
            ? {
                steps: round.summary.error ? [{ key: 'failure', text: round.summary.error, tone: 'fail' }] : [],
                tools: Array.from({ length: round.summary.tools }, () => ({ category: 'file' as const })),
                durationMs: round.summary.durationMs,
                failed: !round.summary.ok,
                running: false,
              }
            : null
          return {
            id: round.id,
            at: round.startedAt,
            finishedAt: round.finishedAt,
            category: round.summary?.category ?? null,
        error: round.summary?.error ?? null,
            status: round.status === 'cancelled' ? 'cancelled' : round.status === 'failed' ? 'failed' : round.status === 'running' ? 'running' : 'done',
            user: userRow ? { id: userRow.id ?? round.id, text: userRow.text, attachments: userRow.attachments ?? [], reactions: userRow.reactions ?? [], at: userRow.createdAt, ...(userRow.clientId ? { clientId: userRow.clientId } : {}), ...(userRow.senderId ? { senderId: userRow.senderId } : {}), ...(typeof userRow.seq === 'number' ? { messageSeq: userRow.seq } : {}), ...(userRow.originChannel ? { originChannel: userRow.originChannel } : {}), read: userRow.read === true } : null,
            process,
            ...(delivery ? { delivery } : {}),
            bubbles: dedupeBubbles(bubbles.map((bubble) => bubbleFromWire(bubble, round.refTaskId))),
            tasks: [],
          }
        })
      return { ...history, rounds: expireQuicks(built, pageParam == null) }
    },
  })
}

/** All loaded rounds, oldest first, older pages in front. */
export function loadedRounds(data: { pages: HistoryPage[] } | undefined): Round[] {
  if (!data) return []
  return [...data.pages].reverse().flatMap((page) => page.rounds)
}
