import type { CobuildCardStatus, CobuildCardType, CobuildSubmissionStatus } from '@cellar/shared'

export type BuildMode = 'timed' | 'goal' | 'long'
export type BuildStatus = 'draft' | 'live' | 'closed'

export interface LobbyBuild {
  id: string
  title: string
  summary: string
  next: string
  mode: BuildMode
  status: BuildStatus
  progress: number
  goal: number
  closesAt: string | null
  queued: number
  working: { name: string; portrait: string | null }[]
}

export interface Build {
  id: string
  title: string
  brief: string
  mode: BuildMode
  status: BuildStatus
  progress: number
  goal: number
  closesAt: string | null
  summary: string
  next: string
  card: string
  official: string
  pageId: string | null
  pageVersion: number
  shareToken: string | null
}

export interface Card {
  id: string
  type: CobuildCardType
  title: string
  goal: string
  acceptance: string
  paths: string[]
  size: 'S' | 'M'
  core: boolean
  points: number
  status: CobuildCardStatus
  likes: number
  needsVote: boolean
  needsDep: boolean
  proposer: string
  claimant: string | null
  notes: number
  createdAt: string
}

export interface Check {
  step: string
  status: 'pass' | 'fail'
  detail: string | null
  ms: number
}

export interface Submission {
  id: string
  cardId: string
  userId: string
  author: string
  pet: string | null
  description: string
  status: CobuildSubmissionStatus
  changedFiles: number
  changedLines: number
  previewKey: string | null
  pageVersion: number | null
  branch: string
  createdAt: string
  checks: Check[]
}

export interface VoteOption {
  id: string
  label: string
  description: string
  previewKey?: string
}

export interface Vote {
  id: string
  buildId: string
  kind: 'contest' | 'next' | 'direction'
  options: VoteOption[]
  closesAt: string
  createdAt: string
  status: string
  result: { winner?: string } | null
  reason: string | null
  counts: { optionId: string; n: number }[]
  myOptionId: string | null
}

export interface Report {
  id: string
  kind: 'battle' | 'stage'
  body: string
  createdAt: string
}

/** The viewer's own card in this build: one at a time. */
export interface Mine {
  claimId: string
  cardId: string
  sideTaskId: string
  deadlineAt: string
}

export interface Detail {
  build: Build
  mine: Mine | null
  cards: Card[]
  submissions: Submission[]
  votes: Vote[]
  reports: Report[]
}

export interface Note {
  id: string
  text: string
  by: string
  at: string
}
