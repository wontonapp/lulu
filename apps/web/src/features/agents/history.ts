import { useQuery } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { dedupeBubbles } from '@/lib/bubbles'

import type { Bubble, Round, RoundProcess } from './model'

interface WireBubble {
  id: string
  roundId: string
  type: 'text' | 'deliverable' | 'page' | 'file' | 'ask'
  text: string | null
  deliverableId?: string
  deliverable?: { name: string; size: number; mime: string; path: string }
  deliverableSize?: number
  deliverableMime?: string
  pageId?: string
  filePath?: string
  questionId?: string
  createdAt: string
}

export interface WireRound {
  round: { id: string; status: 'running' | 'done' | 'failed' | 'cancelled'; startedAt: string; finishedAt: string | null; summary: { tools: number; durationMs: number; ok: boolean; error?: string; category?: string } | null; refTaskId?: string | null }
  bubbles: WireBubble[]
}

interface WireMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  attachments?: string[]
  createdAt: string
}

/** Wire history into the round model; a page fetched for the unread jump lands here too. */
export function historyRounds(rounds: WireRound[], messages: WireMessage[] | undefined): Round[] {
  const users = new Map((messages ?? []).filter((message) => message.role === 'user').map((message) => [message.id, message]))
  return rounds
    .map(({ round, bubbles }): Round => {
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
        status: round.status === 'cancelled' ? 'cancelled' : round.status === 'failed' ? 'failed' : round.status === 'running' ? 'running' : 'done',
        user: user ? { text: user.text, attachments: user.attachments ?? [], at: user.createdAt } : null,
        process,
        bubbles: dedupeBubbles(bubbles.map((bubble): Bubble => {
          if (bubble.type === 'text') {
            return round.refTaskId
              ? { kind: 'notice', id: bubble.id, text: bubble.text ?? '', refTaskId: round.refTaskId }
              : { kind: 'text', id: bubble.id, text: bubble.text ?? '' }
          }
          if (bubble.type === 'ask') return { kind: 'ask', questionId: bubble.questionId ?? bubble.id, question: bubble.text ?? '' }
          if (bubble.type === 'file') {
            const path = bubble.filePath ?? ''
            return { kind: 'file', path, name: path.split('/').pop() || '文件', size: 0, mime: '' }
          }
          if (bubble.type === 'deliverable') {
            return {
              kind: 'deliverable',
              deliverable: { id: bubble.deliverableId, name: bubble.deliverable?.name ?? bubble.text ?? '文件', path: bubble.deliverable?.path ?? '', size: bubble.deliverable?.size ?? bubble.deliverableSize ?? 0, mime: bubble.deliverable?.mime ?? bubble.deliverableMime ?? '' },
            }
          }
          const pageId = bubble.pageId ?? ''
          return {
            kind: 'page',
            page: { id: pageId, title: bubble.text ?? '网页', version: 1, kind: 'page' },
          }
        })),
        tasks: [],
      }
    })
    .sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))
}

/** Older rounds come from the durable round table; events only carry recent ones. */
export function useRoundHistory(taskId: string | null) {
  return useQuery({
    queryKey: ['round-history', taskId],
    enabled: !!taskId,
    staleTime: 30_000,
    queryFn: async () => {
      const [history, detail] = await Promise.all([
        api<{ rounds: WireRound[] }>(`/api/tasks/${encodeURIComponent(taskId!)}/history?limit=100`),
        api<{ messages?: WireMessage[] }>(`/api/tasks/${encodeURIComponent(taskId!)}`),
      ])
      return historyRounds(history.rounds, detail.messages)
    },
  })
}
