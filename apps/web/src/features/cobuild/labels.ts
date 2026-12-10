import { isApiError } from '@/lib/api'
import { describeError, type ErrorCopy } from '@/lib/errors'

import type { BuildMode, Card, Check, Report, Submission, Vote } from './types'

export const MODE: Record<BuildMode, string> = { timed: '限时', goal: '攒点数', long: '长期' }

export const CARD_TYPE: Record<Card['type'], string> = { feature: '新功能', bugfix: '修 bug', research: '调研', contest: '比稿', trial: '试玩' }

/** How a card reads on the board and on its page: its status, except that an open trial card is played rather than claimed. */
export type CardState = Card['status'] | 'playable'

export const cardState = (card: Pick<Card, 'type' | 'status'>): CardState => (card.type === 'trial' && card.status === 'open' ? 'playable' : card.status)

export const CARD_STATUS: Record<CardState, { text: string; tone: string }> = {
  open: { text: '可认领', tone: 'ok' },
  playable: { text: '可试玩', tone: 'ok' },
  claimed: { text: '有人在做', tone: 'info' },
  proposed: { text: '等官方看', tone: 'muted' },
  done: { text: '做完了', tone: 'muted' },
  rejected: { text: '没采纳', tone: 'muted' },
}

/** The board reads top to bottom from what can be picked up to what is over. */
export const CARD_ORDER: CardState[] = ['open', 'playable', 'claimed', 'proposed', 'done', 'rejected']

export const SUBMISSION_STATUS: Record<Submission['status'], { text: string; tone: string }> = {
  checking: { text: '检查中', tone: 'info' },
  check_failed: { text: '检查没过', tone: 'danger' },
  reviewing: { text: '等审核', tone: 'info' },
  voting: { text: '投票中', tone: 'info' },
  merged: { text: '已上线', tone: 'ok' },
  rejected: { text: '没通过', tone: 'muted' },
  conflict: { text: '合并冲突', tone: 'warn' },
  reverted: { text: '已撤回', tone: 'warn' },
  banned: { text: '已封', tone: 'danger' },
}

export const CHECK_STEP: Record<string, string> = {
  scope: '改动范围',
  tests: '测试文件',
  size: '改动大小',
  dep: '依赖',
  entry: '入口',
  network: '联网',
  test: '跑测试',
  publish: '发预览',
  shot: '截图',
}

export const checkLabel = (check: Check): string => CHECK_STEP[check.step] ?? check.step

export const VOTE_KIND: Record<Vote['kind'], string> = { contest: '比稿投票', next: '下一步投票', direction: '方向投票' }

export const REPORT_KIND: Record<Report['kind'], string> = { battle: '战报', stage: '定版报告' }

const ENDED_TEXT = { title: '这个共建已经收官了', hint: '还能看，不能再认领、提卡或投票。' }

/** What a build that is no longer live says where a form to write to it would be. */
export const ENDED: ErrorCopy = { code: 'ended', ...ENDED_TEXT, detail: undefined }

const COPY: Record<string, { title: string; hint: string }> = {
  ended: ENDED_TEXT,
  already_voted: { title: '已经投过了', hint: '一人一票，投了不能改。' },
  claim_taken: { title: '这个共建里你已经有一张卡', hint: '先把手上那张交了或放回。' },
  card_taken: { title: '这张卡被别人拿走了', hint: '换一张还没人做的。' },
  claim_cap: { title: '手上的卡到上限了', hint: '先交掉或放回一张。' },
  contest_full: { title: '比稿的人满了', hint: '等有人放回，或者换一张卡。' },
  trial_not_claimable: { title: '试玩卡不用认领', hint: '直接去玩就行。' },
  daily_cap: { title: '今天提得够多了', hint: '明天再来。' },
  card_limit: { title: '这个共建的卡满了', hint: '等有卡做完再提。' },
}

export function cobuildError(error: unknown): ErrorCopy {
  const base = describeError(error)
  if (!isApiError(error)) return base
  const copy = COPY[error.code]
  if (copy) return { ...base, ...copy }
  // A cobuild 409 conflict names in its message the rule that stopped the write
  // (等检查和审核完再放卡); the site-wide "the state changed, refresh" would hide it.
  if (error.code === 'conflict' && error.message !== '' && error.message !== error.code) return { ...base, title: error.message, hint: '' }
  return base
}
