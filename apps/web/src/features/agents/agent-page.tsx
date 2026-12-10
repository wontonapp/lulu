import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { Mark } from '@/components/mark'
import { Retryable } from '@/lib/retryable'
import { ShareDialog } from '@/features/share/share-dialog'
import { LuluImage } from '@/components/cat-head'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { PageLoading } from '@/components/step-eyes'
import { useMe } from '@/features/auth/session'

import { usePets } from '@/features/pets/data'
import { usePetTap } from '@/features/pets/sound'

import { rememberRead, scheduleRead, takeRead } from '@/features/chat/deferred-read'
import { tasksKey, uploadToTask, useConfirmRead, useTaskDetail, useUnreadAnchor, useWarmTask } from '@/features/tasks/queries'
import { persister, useCacheVerified, useRestoringGate } from '@/lib/query-cache'
import { useProfile } from '@/features/settings/data'
import { followUpProvider } from '@/features/suggest/composer/followup-provider'
import { historyProvider } from '@/features/suggest/composer/history-provider'
import { rememberHistory } from '@/features/suggest/composer/history-store'
import { FollowUpChips } from '@/features/suggest/followup/followup-chips'
import { useFollowUps } from '@/features/suggest/followup/store'
import { trackSuggestion } from '@/features/suggest/telemetry'
import type { SuggestContext } from '@/features/suggest/types'
import { sameBubble } from './same-bubble'
import { PAGE_AREA, useFrameHeight } from '@/features/shell/frame'
import { useIsMobile } from '@/hooks/use-media'
import { cn } from '@/lib/utils'
import { useTyping } from '@/hooks/use-typing'
import { useTaskStream } from '@/hooks/use-task-stream'
import { api, isApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { newClientId, type SendResult } from '@/lib/pending-send'
import { chatBody } from '@/lib/send-message'
import { orderRounds } from '@/lib/round-order'
import { enqueueUploads, waitUploads } from '@/lib/upload-files'


import { pendingSideChat, useNewTask } from './open-side'
import { Conversation } from './conversation'
import { SafetyDigestBar, StatusStrip, useSafetyDigest } from './safety'
import { usePetPlayback } from './pet-playback'
import { AgentSidebar } from './agent-sidebar'
import { useSeenSeq } from '@/features/chat/seen-seq'
import { batchText, useAgent, useAgentActivity, useAgentChats, useUpdateAgent, useAgentTasks, toProfile, overviewKey } from './data'
import { historySettled } from './use-bubble-target'
import { historyRounds, loadedRounds, mergeRoundUser, useRoundHistory, type WireRound } from './history'
import { activityStep, groupSteps, type ActivityStep } from './status-steps'
import { agentStateFrom, mergedOutcome, previousTurn, type AgentState, type PageRef, type Round } from './model'
import { useAgentFold } from './view'

const OPENERS = ['画一只在骑自行车的鹈鹕', '把“明天上午十点开会”改得更委婉', '列一个周末的两天计划']

/** No event for this long while running: the stream probably lost some. */
const LIVE_STALE_MS = 30_000

// Panels outside the first screen load on use, through Retryable so a failed
// chunk keeps the conversation and can be retried (React.lazy would cache the
// rejected promise forever).
const loadPagePanel = () => import('@/features/pages/page-panel').then((m) => ({ default: m.PagePanel }))
const loadStarterPicker = () => import('@/features/pets/starter-page').then((m) => ({ default: m.StarterPicker }))
const loadMemoryPage = () => import('./memory-page').then((m) => ({ default: m.MemoryPage }))
const loadStatusPanel = () => import('./status-panel').then((m) => ({ default: m.StatusPanel }))
const loadFilePanel = () => import('./file-panel').then((m) => ({ default: m.FilePanel }))

export function AgentPage({ section }: { section?: 'memory' }) {
  const navigate = useNavigate()
  const mobile = useIsMobile()
  const client = useQueryClient()
  const verified = useCacheVerified()
  const agent = useAgent(verified)
  const chats = useAgentChats(verified)
  const newTask = useNewTask()
  const updateAgent = useUpdateAgent()
  const pets = usePets(verified)
  const taskCards = useAgentTasks(verified)
  const [page, setPage] = useState<PageRef | null>(null)
  const [file, setFile] = useState<import('./file-panel').OpenedFile | null>(null)
  const me = useMe()
  const [statusOpen, setStatusOpen] = useState(false)
  const [draft, setDraft] = useState<{ text: string; seq: number } | null>(null)
  const height = useFrameHeight()

  const petList = pets.data ?? []
  const activePet = petList.find((pet) => pet.id === agent.data?.activePetId)
  const profile = toProfile(agent.data, activePet?.clips ?? [])
  const petTap = usePetTap(profile?.clips ?? [])
  const mainChatId = agent.data?.mainChatId ?? null
  const taskId = mainChatId
  const [olderRounds, setOlderRounds] = useState<Round[]>([])
  // The cached screen paints first; no request starts until restore settles.
  const restoring = useRestoringGate()
  const blocked = restoring || !verified
  const detail = useTaskDetail(taskId, !blocked)
  const anchor = useUnreadAnchor(`task:${taskId}`, detail.data, detail.dataUpdatedAt)
  const confirm = useConfirmRead(taskId, [], verified)
  const sendRead = useCallback((id: string, seq: number) => {
    if (!persister.verified()) {
      rememberRead(id, seq)
      scheduleRead(id, 500, (value) => sendRef.current(id, value))
      return
    }
    void api(`/api/tasks/${encodeURIComponent(id)}/read`, { method: 'POST', body: { seq } })
      .then(() => Promise.all([client.invalidateQueries({ queryKey: tasksKey }), client.invalidateQueries({ queryKey: overviewKey }), client.invalidateQueries({ queryKey: ['task', id] })]))
      .catch(() => undefined)
  }, [client])
  const sendRef = useRef(sendRead)
  sendRef.current = sendRead
  const confirmSeen = useCallback((seq: number) => {
    if (!taskId) return
    if (mobile && persister.verified()) confirm(seq)
    else rememberRead(taskId, seq)
  }, [confirm, mobile, taskId])
  useEffect(() => {
    const id = taskId
    if (!id) return
    const kept = takeRead(id)
    if (kept !== undefined) rememberRead(id, kept)
    return () => {
      const seq = takeRead(id)
      if (seq === undefined) return
      rememberRead(id, seq)
      scheduleRead(id, 1_000, (value) => sendRef.current(id, value))
    }
  }, [taskId])
  // A card-only unread has no seq, so the divider never fires; confirm it
  // again while the page is visible and the API still reports unread. Any
  // ordinary unread at the same time waits for the seen-seq path instead.
  const cardUnread = detail.data?.firstUnreadSeq === null && (detail.data?.unread ?? 0) > 0
  useEffect(() => {
    if (!verified || !taskId || !detail.isSuccess || detail.data.task.kind !== 'main' || !cardUnread) return
    const ask = (): void => {
      if (document.visibilityState !== 'visible') return
      const seq = Math.max(0, ...(detail.data.messages ?? []).map((message) => message.seq))
      void api(`/api/tasks/${encodeURIComponent(taskId)}/read`, { method: 'POST', body: { seq } })
        .then(() => Promise.all([client.invalidateQueries({ queryKey: ['task', taskId] }), client.invalidateQueries({ queryKey: overviewKey })]))
        .catch(() => undefined)
    }
    ask()
    document.addEventListener('visibilitychange', ask)
    return () => document.removeEventListener('visibilitychange', ask)
  }, [cardUnread, client, detail.data?.firstUnreadSeq, detail.data?.task.kind, detail.data?.unread, detail.isSuccess, taskId, verified])
  useWarmTask(taskId, !blocked)
  // Wake-ups and quiet spells refetch the row; the stream only adds detail.
  const syncStatus = (): void => {
    if (!taskId) return
    void client.invalidateQueries({ queryKey: ['task', taskId] })
    void client.invalidateQueries({ queryKey: ['round-history', taskId] })
    void client.invalidateQueries({ queryKey: tasksKey })
    void client.invalidateQueries({ queryKey: overviewKey })
  }
  const history = useRoundHistory(taskId, !blocked)
  // Nothing before `liveFrom` is replayed: those rounds come from the table.
  const safety = useSafetyDigest(verified)
  const stream = useTaskStream(taskId, {
    fold: false,
    onSync: syncStatus,
    from: history.data?.pages[0]?.liveFrom ?? null,
    onEvent: (event) => {
      if (event.kind === 'safety.digest') void client.invalidateQueries({ queryKey: ['safety-digest'] })
      if (event.kind === 'task.status_note') {
        void client.invalidateQueries({ queryKey: ['task', taskId] })
        void client.invalidateQueries({ queryKey: ['safety-digest'] })
      }
    },
  })
  const typing = useTyping(taskId)
  const view = useAgentFold(stream, taskId)
  const suggestProfile = useProfile(verified)
  const followUps = useFollowUps(stream.events, detail.data?.followUps)
  useEffect(() => {
    if (!followUps || suggestProfile.data?.profile?.suggestFollowups !== true) return
    trackSuggestion('followup', 'shown', mobile ? 'mobile' : 'desktop')
  }, [followUps?.roundId, suggestProfile.data?.profile?.suggestFollowups, mobile])
  const rounds = useMemo(() => {
    const merged = new Map(loadedRounds(history.data).map((round) => [round.id, round]))
    for (const round of olderRounds) if (!merged.has(round.id)) merged.set(round.id, round)
    for (const round of view.rounds) {
      const old = merged.get(round.id)
      if (!old) {
        merged.set(round.id, round)
        continue
      }
      const bubbles = old.bubbles.filter((bubble) => !bubble.id || !view.removedBubbles.has(bubble.id))
      for (const bubble of round.bubbles) {
        const at = bubbles.findIndex((one) => sameBubble(one, bubble))
        if (at < 0) bubbles.push(bubble)
        else if (bubble.kind === 'image') bubbles[at] = bubble
      }
      // The table is the truth once a round ended; events only move a round
      // that is still running. Otherwise an old bubble regains "在想".
      merged.set(round.id, {
        ...round,
        ...old,
        delivery: view.deliveries.get(round.id) ?? round.delivery ?? old.delivery,
        user: mergeRoundUser(old.user, round.user),
        ...mergedOutcome(old, round),
        bubbles: bubbles.map((bubble) => ({ ...bubble, ...(bubble.id && view.bubbleDeliveries.has(bubble.id) ? { delivery: view.bubbleDeliveries.get(bubble.id) } : {}) })),
        process: round.process ?? old.process,
        finishedAt: old.finishedAt ?? round.finishedAt,
      })
    }
    // Message seq per round, so the divider can be confirmed when visible.
    const seqs = new Map<string, number>()
    for (const message of detail.data?.messages ?? []) {
      if (!message.roundId || !message.seq) continue
      seqs.set(message.roundId, Math.max(seqs.get(message.roundId) ?? 0, message.seq))
    }
    const overlaid = [...merged.values()].map((round) => ({
      ...round,
      delivery: view.deliveries.get(round.id) ?? round.delivery,
      bubbles: round.bubbles.filter((bubble) => !bubble.id || !view.removedBubbles.has(bubble.id)).map((bubble) => ({ ...bubble, ...(bubble.id && view.bubbleDeliveries.has(bubble.id) ? { delivery: view.bubbleDeliveries.get(bubble.id) } : {}) })),
    }))
    const sorted = orderRounds(overlaid.map((round) => ({ ...round, at: round.at ?? round.user?.at ?? null, ...(seqs.has(round.id) ? { seq: seqs.get(round.id) } : {}) })))
    const last = sorted.length - 1
    return sorted.map((round, index) =>
      index === last
        ? round
        : { ...round, bubbles: round.bubbles.map((bubble) => (bubble.kind === 'text' || bubble.kind === 'ask') && bubble.card?.kind === 'quick' && !bubble.expired ? { ...bubble, expired: true } : bubble) },
    )
  }, [history.data, olderRounds, view.rounds, view.deliveries, view.bubbleDeliveries, view.removedBubbles, view.deliveryVersion, detail.data?.messages])

  const lastUserText = rounds.at(-1)?.user?.text
  const suggestContext = useMemo(
    (): Omit<SuggestContext, 'text' | 'cursor' | 'isMobile'> => ({ chatId: taskId, chatKind: 'main', projectId: null, ...(lastUserText ? { lastUserMessage: lastUserText } : {}) }),
    [taskId, lastUserText],
  )
  const suggestHistory = suggestProfile.data?.profile?.suggestHistory !== false
  const suggestionProviders = useMemo(() => {
    const list = []
    if (suggestProfile.data?.profile?.suggestFollowups === true && followUps) list.push(followUpProvider(() => followUps.items))
    if (suggestHistory && me.data?.id) list.push(historyProvider(me.data.id))
    return list
  }, [followUps, me.data?.id, suggestProfile.data?.profile?.suggestFollowups, suggestHistory])

  const loadUnread = useCallback(async () => {
    const wanted = anchor.firstUnreadRoundId
    if (!wanted || !taskId) return
    let loaded = [...olderRounds, ...loadedRounds(history.data)]
    let before = anchor.firstUnreadAt === null ? undefined : Date.parse(anchor.firstUnreadAt) + 1
    let beforeId: string | undefined
    for (let page = 0; page < 200; page += 1) {
      if (loaded.some((round) => round.id === wanted)) return
      const oldest = loaded.reduce<Round | null>((min, round) => (round.at && (!min || round.at < min.at!) ? round : min), null)
      if (before === undefined && oldest?.at) before = Date.parse(oldest.at)
      if (before === undefined) break
      if (!beforeId && oldest?.at && Date.parse(oldest.at) === before) beforeId = oldest.id
      const body = await api<{ rounds: WireRound[] }>(`/api/tasks/${encodeURIComponent(taskId)}/history`, {
        query: { before, limit: 100, ...(beforeId ? { beforeId } : {}) },
      })
      if (body.rounds.length === 0) break
      const mapped = historyRounds(body.rounds, detail.data?.messages)
      setOlderRounds((current) => [...mapped, ...current])
      loaded = [...mapped, ...loaded]
      const tail = body.rounds[body.rounds.length - 1]!.round
      before = Date.parse(tail.startedAt)
      beforeId = tail.id
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    if (!loaded.some((round) => round.id === wanted)) throw new Error('未读消息没加载出来')
  }, [anchor.firstUnreadAt, anchor.firstUnreadRoundId, detail.data?.messages, history.data, olderRounds, taskId])

  const loadOlder = (): void => {
    if (history.hasNextPage && !history.isFetchingNextPage) void history.fetchNextPage()
  }

  // The row is the truth; a newer event may still say `running`. When the
  // stream missed the end of a round, only the row knows.
  const serverTask = detail.data?.task ?? null
  const serverAt = serverTask?.updatedAt ? Date.parse(serverTask.updatedAt) : 0
  const eventAt = stream.view.lastTs ? Date.parse(stream.view.lastTs) : 0
  // A row that changed while this page was closed still says what it said
  // then. Until it is read once here it cannot claim a run is under way:
  // the tall working header would paint and then collapse under the finger.
  const [rowRead, setRowRead] = useState(false)
  const rowSettled = detail.data !== undefined && !detail.isFetching
  useEffect(() => {
    if (rowSettled) setRowRead(true)
  }, [rowSettled])
  const rowDoubted = !rowRead && !rowSettled && client.getQueryState(['task', taskId])?.isInvalidated === true
  const rowStatus = rowDoubted && (serverTask?.status === 'running' || serverTask?.status === 'queued') ? null : (serverTask?.status ?? null)
  const status =
    stream.view.status && eventAt > serverAt
      ? stream.view.status
      : (rowStatus ?? stream.view.status)
  const running = status === 'running' || status === 'queued'
  const watching = running || status === 'waiting_user'
  // Idle pages do not need a request a second; the stream already carries the run.
  const activityOn = running || Boolean(statusOpen)
  const activity = useAgentActivity(verified && activityOn)
  const activityData = activityOn ? activity.data : undefined
  // A lost event must not freeze the header; refetch the row and resume
  // reading from the last seq after a quiet spell.
  useEffect(() => {
    if (!taskId || !watching) return
    const timer = window.setInterval(() => {
      if (Date.now() - stream.touchedAt() < LIVE_STALE_MS) return
      stream.resync()
    }, 5_000)
    return () => window.clearInterval(timer)
  }, [taskId, watching, stream.resync, stream.touchedAt])
  const liveRound = view.rounds.find((round) => round.id === view.liveRoundId) ?? null
  const liveSteps = (liveRound?.process?.steps ?? []).filter((step) => step.key !== 'reasoning' && step.key !== 'failure').map((step): ActivityStep => ({ key: step.key, kind: 'other', text: step.text, sort: step.text, detail: null }))
  const activeActivity = activityData?.roundId && activityData.roundId === view.liveRoundId ? activityData : null
  const steps = activeActivity?.steps.length ? activeActivity.steps.map(activityStep) : liveSteps
  const runningTasks = (taskCards.data ?? []).filter((task) => ['running', 'waiting_user', 'queued'].includes(task.status))
  const panelTasks = activeActivity?.tasks.length
    ? activeActivity.tasks
    : runningTasks.map((task) => ({ id: task.id, title: task.title || '一件事', status: task.status, progress: 0 }))
  const liveStep = running ? (steps.at(-1)?.text ?? null) : null
  const batch = activityData?.batch ?? null
  // Counted from the task list every page already holds, not from the activity
  // read: the line must not change when the panel opens or closes.
  const background = batchText({
    working: runningTasks.filter((task) => task.status !== 'waiting_user').length,
    waiting: runningTasks.filter((task) => task.status === 'waiting_user').length,
  })
  const quota = activityData?.quota ?? null
  const quotaText = quota?.paused ? `到了用量上限（${new Date(quota.resetsAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 恢复）` : null
  // Only the newest round can still be retried; a failure with a later round
  // after it is history.
  const newestRound = rounds.at(-1) ?? null
  const failedRound = !running && newestRound?.status === 'failed' ? newestRound : null
  const retryRound = (round: { category?: string | null }) => void send(round.category === 'step_limit' ? '接着上次没做完的做' : '重试上一轮', [])
  const retryDelivery = (roundId: string): void => {
    void api(`/api/tasks/${encodeURIComponent(taskId ?? '')}/rounds/${encodeURIComponent(roundId)}/retry`, { method: 'POST', body: {} })
      .then(() => client.invalidateQueries({ queryKey: ['round-history', taskId] }))
      .catch((failure: unknown) => {
        const copy = describeError(failure)
        toast.error(copy.title, { description: copy.hint })
      })
  }
  // The step under way is the capsule's own line; the panel holds what came before it.
  const folded = groupSteps(steps)
  const earlier = running ? folded.slice(0, -1) : folded
  const canOpenStatus = earlier.length > 0 || failedRound !== null || Boolean(quota?.paused) || panelTasks.length > 0
  // A panel left open with nothing to show must not spring back up by itself
  // when the next round has something.
  useEffect(() => {
    if (!canOpenStatus) setStatusOpen(false)
  }, [canOpenStatus])
  const playback = usePetPlayback(view.clip, profile?.clips ?? [], activePet?.unlocked ?? [])
  // One source with the sidebar: this run's status first, then the account-wide
  // live state (a side chat may be running while this page is idle).
  const state = status === 'waiting_user'
    ? 'waiting'
    : running
      ? 'working'
      : ((activityData?.state as AgentState | undefined) ?? agentStateFrom(status, view.state !== 'idle' ? view.state : rowDoubted ? undefined : profile?.state))
  const clips = profile?.clips ?? []
  const fallbackClip = state === 'working'
    ? clips.find((clip) => clip.name.startsWith('work'))
    : clips.find((clip) => clip.name.startsWith('idle'))

  useEffect(() => {
    document.title = profile ? `${profile.name} · 噜噜` : '噜噜'
  }, [profile])
  useEffect(() => {
    if (taskId) void client.invalidateQueries({ queryKey: tasksKey })
  }, [taskId, client])

  const send = async (text: string, files: File[], clientId = newClientId(), typingNow?: boolean, row: (item: import('@/lib/upload-queue').UploadItem) => void = () => {}, ack = () => {}, existing: import('@/lib/upload-queue').UploadItem[] = []): Promise<SendResult> => {
    if (!taskId) throw new Error('对话还没准备好，稍后再发')
    // A side chat may still be starting: the reader is already on their way
    // there, so the message belongs to it, not to this conversation.
    const target = (await pendingSideChat()) ?? taskId
    const waiting = files.length === 0 && existing.length === 0 ? await waitUploads(me.data?.id ?? '', clientId) : existing
    const attachments = files.length > 0 ? await enqueueUploads(me.data?.id ?? '', target, clientId, files, row) : waiting.map((one) => one.storedPath ?? '')
    if (attachments.some((path) => !path)) throw new Error('有文件没传完')
    ack()
    const result = await api<SendResult>(`/api/tasks/${encodeURIComponent(target)}/messages`, { method: 'POST', body: chatBody(text, clientId, typingNow ?? typing.recent(), attachments) })
    void client.invalidateQueries({ queryKey: tasksKey })
    return result
  }

  /** A card click approves the item on the server; the answer text goes through send. */
  const confirmInstall = async (item: { source: string; ref: string }, proposalId: string): Promise<string> => {
    if (!taskId) throw new Error('还没连上对话')
    const result = await api<{ text: string }>(`/api/connectors/catalog/proposals/${encodeURIComponent(proposalId)}/confirm`, {
      method: 'POST',
      body: { source: item.source, ref: item.ref, taskId },
    })
    return result.text
  }

  const stop = async (): Promise<void> => {
    if (!taskId) return
    try {
      await api(`/api/tasks/${encodeURIComponent(taskId)}/stop`, { method: 'POST', body: {} })
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    }
  }

  const sidebar = (
    <AgentSidebar
      agent={profile ?? undefined}
      pending={agent.isPending}
      active={section ? 'other' : 'main'}
      sideChats={chats.data ?? []}
      activeSideId={null}
      activeTaskId={null}
      tasks={taskCards.data ?? []}
      tasksPending={taskCards.isPending}
      state={state}
      onNewSideChat={newTask.start}
      {...(mobile ? { onPick: () => navigate('/') } : {})}
    />
  )

  // The conversation frame stays while offline; only the data is missing.
  const offlineFrame = (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-(--bar) shrink-0 items-center gap-2 px-3">
        <Mark />
        <span className="text-sm font-medium">对话</span>
      </header>
      <div className="min-h-0 flex-1" />
    </div>
  )
  const offlinePage = mobile ? (
    <div className={height}>{offlineFrame}</div>
  ) : (
    <div className="flex h-dvh">
      <aside className="w-64 shrink-0 border-r">{sidebar}</aside>
      <main {...PAGE_AREA} className="relative min-w-0 flex-1">{offlineFrame}</main>
    </div>
  )

  const transport = agent.isError && (isApiError(agent.error, 'network') || isApiError(agent.error, 'api_down') || isApiError(agent.error, 'timeout'))
  if (agent.isError && !transport) return <ErrorState className="pt-10" error={agent.error} onRetry={() => void agent.refetch()} />
  // Nothing cached: a bare frame, not shimmer that reads as loading. With data,
  // the normal conversation below just keeps what it had.
  if (transport && (!profile || !mainChatId)) return offlinePage
  if ((agent.isPending && !transport) || !profile || !mainChatId) {
    if (!profile && me.isError) return offlinePage
    if (typeof navigator !== 'undefined' && !navigator.onLine && !profile) return offlinePage
    return <PageLoading className={height} />
  }

  if (pets.data && !profile.activePet && petList.length === 0) return <Navigate to="/welcome" replace />

  if (section) {
    const content = <Retryable load={loadMemoryPage} fallback={<PageLoading className="h-dvh" />} agentName={profile?.name?.trim() || '噜噜'} portrait={profile?.portraitSmall} />
    if (mobile) {
      return (
        <div className="h-dvh">{content}</div>
      )
    }
    return (
      <div className="flex h-dvh">
        <aside className="w-64 shrink-0 border-r">{sidebar}</aside>
        <main {...PAGE_AREA} className="relative min-w-0 flex-1">{content}</main>
      </div>
    )
  }

  const conversation = (
    <Conversation
      key={taskId}
      name={profile.name}
      portrait={profile.portrait}
      portraitSmall={profile.portraitSmall}
      portraitFallback={profile.activePet?.portraitFallback}
      transparentPortrait={profile.activePet?.transparentPortrait}
      state={state}
      background={background}
      quotaText={quotaText}
      onTyping={typing}
      systemTop={<><StatusStrip notes={detail.data?.statusNotes ?? []} /><SafetyDigestBar items={safety.data?.items ?? []} /></>}
      {...(canOpenStatus ? { onOpenStatus: () => setStatusOpen((value) => !value) } : {})}
      statusPanel={
        statusOpen && canOpenStatus ? (
          <Retryable load={loadStatusPanel} fallback={null} compact
            earlier={earlier}
            tasks={panelTasks}
            batch={batch}
            context={activityData?.context ?? null}
            pausedAt={quota?.paused ? quota.resetsAt : null}
            onStopAll={() => {
              void api('/api/agent/tasks/stop', { method: 'POST', body: {} }).then(() => client.invalidateQueries({ queryKey: overviewKey }))
            }}
            failedRound={failedRound}
            previousRound={previousTurn(rounds, rounds.length - 1)}
            onRetry={() => failedRound && retryRound(failedRound)}
            onStopTask={(id: string) => {
              void api(`/api/tasks/${encodeURIComponent(id)}/stop`, { method: 'POST', body: {} }).then(() => client.invalidateQueries({ queryKey: overviewKey }))
            }}
            onClose={() => setStatusOpen(false)}
          />
        ) : null
      }
      clip={petTap.clip ?? playback.clip ?? fallbackClip ?? null}
      clipMode={petTap.clip ? 'once' : playback.mode}
      playClip={playback.motion}
      onClipEnd={() => {
        if (petTap.clip) petTap.end()
        else playback.ended()
      }}
      onTap={petTap.tap}
      clipToken={petTap.clip ? petTap.token : playback.token}
      clipNow={petTap.clip !== null}
      stepKind={running ? (steps.at(-1)?.kind ?? null) : null}
      rounds={view.ask ? rounds.map((round) => ({ ...round, bubbles: round.bubbles.filter((bubble) => bubble.kind !== 'ask' || bubble.questionId !== view.ask!.questionId) })) : rounds}
      liveRoundId={view.liveRoundId}
      {...(history.hasNextPage ? { onOlder: loadOlder, fetchingOlder: history.isFetchingNextPage } : {})}
      historyReady={historySettled(history)}
      historyFailed={history.isFetchNextPageError}
      running={running}
      ask={view.ask}
      sideChats={chats.data ?? []}
      sideChatId={null}
      onOpenPage={(target) => {
        setFile(null)
        setPage(target)
      }}
      onOpenFile={(target) => {
        setPage(null)
        setFile(target)
      }}
      onAnswer={async (text) => { await send(text, []) }}
      onInstall={confirmInstall}
      onStop={stop}
      onRetry={retryRound}
      onRetryDelivery={retryDelivery}
      onSend={send}
      draft={draft}
      suggestContext={suggestContext}
      suggestionProviders={suggestionProviders}
      onMessageSubmitted={(value) => {
        if (!suggestHistory || !me.data?.id) return
        void rememberHistory(me.data.id, {
          text: value,
          chatKind: 'main',
          chatId: taskId,
          projectId: null,
          ...(lastUserText ? { prevText: lastUserText } : {}),
        })
      }}
      renderRoundFooter={(round) => {
        if (suggestProfile.data?.profile?.suggestFollowups !== true || !followUps || followUps.roundId !== round.id) return null
        return (
          <FollowUpChips
            items={followUps.items}
            onPick={(prompt) => {
              trackSuggestion('followup', 'accepted', mobile ? 'mobile' : 'desktop')
              setDraft({ text: prompt, seq: Date.now() })
            }}
          />
        )
      }}
      share={<ShareDialog taskId={mainChatId} owner />}
      taskId={mainChatId}
      unread={anchor.unread}
      firstUnreadRoundId={anchor.firstUnreadRoundId}
      firstUnreadSeq={anchor.firstUnreadSeq ?? detail.data?.firstUnreadSeq ?? null}
      ready={detail.isSuccess}
      onLoadUnread={loadUnread}
      onSeen={confirmSeen}
      pet={profile.activePet ? { name: profile.activePet.name, portrait: profile.activePet.portraitSmall ?? profile.activePet.portrait, portraitFallback: profile.activePet.portraitFallback, transparentPortrait: profile.activePet.transparentPortrait } : null}
      empty={
        profile.activePet ? (
          <div className="space-y-3 py-6 text-center">
            <p className="text-sm text-muted-foreground">和{profile.name}说点什么吧</p>
            <div className="flex flex-wrap justify-center gap-2">
              {OPENERS.map((opener) => (
                <button key={opener} type="button" onClick={() => setDraft({ text: opener, seq: Date.now() })} className="min-h-9 rounded-full border bg-card px-3 py-2 text-xs text-foreground transition-colors hover:border-ring/60 md:min-h-7 md:py-1">
                  {opener}
                </button>
              ))}
            </div>
          </div>
        ) : petList.length > 0 ? (
          <div className="mx-auto max-w-md space-y-3 py-6">
            <p className="text-center text-sm text-muted-foreground">先挑一只噜噜</p>
            <div className="grid grid-cols-4 gap-2">
              {petList.map((pet) => (
                <button key={pet.id} type="button" onClick={() => void updateAgent.mutateAsync({ activePetId: pet.id, name: profile.name === '小助手' || profile.name === '噜噜' ? pet.name : profile.name })} aria-label={pet.name}>
                  <LuluImage src={pet.portraitSmall ?? pet.portrait} fallback={pet.portraitFallback} transparent={pet.transparentPortrait} alt={pet.name} className="aspect-square w-full rounded-lg border" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-lg space-y-4 py-6">
            <p className="text-center text-sm text-muted-foreground">先挑一只噜噜</p>
            <Retryable load={loadStarterPicker} fallback={<PageLoading />} compact onPicked={(pet: { id: string; name: string }) => void updateAgent.mutateAsync({ activePetId: pet.id, name: profile.name === '小助手' || profile.name === '噜噜' ? pet.name : profile.name })} />
          </div>
        )
      }
    />
  )

  if (mobile) {
    return (
      <div className={cn('flex flex-col', height)}>
        <div className="min-h-0 flex-1">{conversation}</div>
        {page && <AgentPagePanel page={page} onClose={() => setPage(null)} />}
        {file && <FilePanelProxy file={file} taskId={taskId} onClose={() => setFile(null)} />}
      </div>
    )
  }

  return (
    <div className="flex h-dvh">
      <aside className="w-64 shrink-0 border-l-0 border-r">{sidebar}</aside>
      <div {...PAGE_AREA} className="relative flex min-w-0 flex-1">
        <main className="min-w-0 flex-1">{conversation}</main>
        {(page || file) && (
          <aside className="flex w-[38%] min-w-[320px] max-w-[600px] shrink-0 flex-col">
            {file ? (
              <FilePanelProxy file={file} taskId={taskId} onClose={() => setFile(null)} />
            ) : page ? (
              <AgentPagePanel page={page} onClose={() => setPage(null)} />
            ) : null}
          </aside>
        )}
      </div>
    </div>
  )
}

function AgentPagePanel({ page, onClose }: { page: PageRef; onClose: () => void }) {
  return <Retryable load={loadPagePanel} fallback={null} compact pageId={page.id} initial={page} onClose={onClose} />
}

import type { OpenedFile } from './file-panel'

function FilePanelProxy({ file, taskId, onClose }: { file: OpenedFile; taskId: string | null; onClose: () => void }) {
  return <Retryable load={loadFilePanel} fallback={null} compact file={file} taskId={taskId} onClose={onClose} />
}
