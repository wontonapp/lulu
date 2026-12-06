import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { Mark } from '@/components/brand'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { PageLoading } from '@/components/step-eyes'
import { useMe } from '@/features/auth/session'
import { useBrowserNotifications, useNotifications } from '@/features/notifications/data'
import { PagePanel } from '@/features/pages/page-panel'
import { ShareDialog } from '@/features/share/share-dialog'
import { usePets } from '@/features/pets/data'
import { usePetTap } from '@/features/pets/sound'
import { StarterPicker } from '@/features/pets/starter-page'
import { tasksKey, uploadToTask, useTaskDetail, useUnreadBoundary, useWarmTask, type UnreadBoundary } from '@/features/tasks/queries'
import { useIsMobile } from '@/hooks/use-media'
import { useTyping } from '@/hooks/use-typing'
import { useTaskStream } from '@/hooks/use-task-stream'
import { api, isApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { newClientId } from '@/lib/pending-send'
import { uploadMissing } from '@/lib/upload'

import { AgentSidebar } from './agent-sidebar'
import { pendingSideChat, startSideChat } from './open-side'
import { Conversation } from './conversation'
import { useClearMemories, useDeleteMemory, useMemories } from '@/features/settings/data'
import { useAgent, useAgentActivity, useAgentChats, useCreateSideChat, useUpdateAgent, useAgentTasks, toProfile, overviewKey, type WireOverview, type WirePet } from './data'
import { MemoryPage, type MemoryGroup } from './memory-page'
import { historyRounds, useRoundHistory, type WireRound } from './history'
import { AgentSettingsPage } from './settings-page'
import { StatusPanel } from './status-panel'
import { activityTarget, activityText, agentStateFrom, type ActivityTarget, type AgentSettings, type AgentState, type PageRef, type Round, type ToolCategory } from './model'
import { MobileTabs } from './shell'
import { resolveClip, useAgentFold } from './view'

/** No event for this long while running: the stream probably lost some. */
const LIVE_STALE_MS = 30_000

export function AgentPage({ section }: { section?: 'memory' | 'settings' }) {
  const navigate = useNavigate()
  const mobile = useIsMobile()
  const client = useQueryClient()
  const agent = useAgent()
  const chats = useAgentChats()
  const createSide = useCreateSideChat()
  const memories = useMemories()
  const updateAgent = useUpdateAgent()
  const deleteMemory = useDeleteMemory()
  const clearMemories = useClearMemories()
  const pets = usePets()
  const taskCards = useAgentTasks()
  const notifications = useNotifications()
  const [page, setPage] = useState<PageRef | null>(null)
  const [file, setFile] = useState<import('./file-panel').OpenedFile | null>(null)
  const me = useMe()
  const [statusOpen, setStatusOpen] = useState(false)

  const petList = pets.data ?? []
  const activePet = petList.find((pet) => pet.id === agent.data?.activePetId)
  const profile = toProfile(agent.data, activePet?.clips ?? [])
  const petTap = usePetTap(profile?.clips ?? [])
  const mainChatId = agent.data?.mainChatId ?? null
  const taskId = mainChatId
  // The stored mark before this visit is the boundary; the peek does not move it.
  const boundary = useUnreadBoundary<UnreadBoundary>(taskId ?? '', async () => api<UnreadBoundary>(`/api/tasks/${encodeURIComponent(taskId ?? '')}?peek=1`), !!taskId)
  const [olderRounds, setOlderRounds] = useState<Round[]>([])
  const detail = useTaskDetail(taskId, boundary?.readAt ?? null, boundary !== null)
  useWarmTask(taskId)
  // Wake-ups and quiet spells refetch the row; the stream only adds detail.
  const syncStatus = (): void => {
    if (!taskId) return
    void client.invalidateQueries({ queryKey: ['task', taskId] })
    void client.invalidateQueries({ queryKey: tasksKey })
    void client.invalidateQueries({ queryKey: overviewKey })
  }
  const stream = useTaskStream(taskId, { fold: false, onSync: syncStatus })
  const typing = useTyping(taskId)
  const view = useAgentFold(stream, taskId)
  const history = useRoundHistory(taskId)
  const rounds = useMemo(() => {
    const merged = new Map((history.data ?? []).map((round) => [round.id, round]))
    for (const round of olderRounds) if (!merged.has(round.id)) merged.set(round.id, round)
    for (const round of view.rounds) {
      const old = merged.get(round.id)
      if (!old) {
        merged.set(round.id, round)
        continue
      }
      const bubbles = [...old.bubbles]
      for (const bubble of round.bubbles) {
        const same = bubbles.some((one) => {
          if (one.kind !== bubble.kind) return false
          if (one.kind === 'text' && bubble.kind === 'text') return one.id === bubble.id || one.text === bubble.text
          if (one.kind === 'page' && bubble.kind === 'page') return one.page.id === bubble.page.id
          if (one.kind === 'ask' && bubble.kind === 'ask') return one.questionId === bubble.questionId
          if (one.kind === 'deliverable' && bubble.kind === 'deliverable') return one.deliverable.id === bubble.deliverable.id
          if (one.kind === 'file' && bubble.kind === 'file') return one.path === bubble.path
          if (one.kind === 'notice' && bubble.kind === 'notice') return one.text === bubble.text
          return false
        })
        if (!same) bubbles.push(bubble)
      }
      merged.set(round.id, { ...old, ...round, bubbles, process: round.process ?? old.process })
    }
    return [...merged.values()].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))
  }, [history.data, olderRounds, view.rounds])

  const loadUnread = useCallback(async () => {
    const anchor = boundary?.firstUnreadRoundId ?? null
    if (!anchor || !taskId) return
    let loaded = [...olderRounds, ...(history.data ?? [])]
    for (let page = 0; page < 40; page += 1) {
      if (loaded.some((round) => round.id === anchor)) return
      const oldest = loaded.reduce<string | null>((min, round) => (round.at && (min === null || round.at < min) ? round.at : min), null)
      if (oldest === null) break
      const body = await api<{ rounds: WireRound[] }>(`/api/tasks/${encodeURIComponent(taskId)}/history`, {
        query: { before: Date.parse(oldest), limit: 100 },
      })
      if (body.rounds.length === 0) break
      const mapped = historyRounds(body.rounds, detail.data?.messages)
      setOlderRounds((current) => [...mapped, ...current])
      loaded = [...mapped, ...loaded]
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    throw new Error('未读消息没加载出来')
  }, [detail.data?.messages, history.data, olderRounds, boundary?.firstUnreadRoundId ?? null, taskId])

  const memoryGroups = useMemo<MemoryGroup[]>(() => {
    const items = memories.data?.memories ?? []
    return [
      {
        key: 'about',
        title: '关于我',
        aboutMe: true,
        items: items.filter((one) => one.scope === 'about_me').map((one) => ({ id: one.id, text: one.text, createdAt: one.createdAt })),
      },
      {
        key: 'agent',
        title: profile?.name ?? 'Agent',
        portrait: profile?.portraitSmall,
        items: items.filter((one) => one.scope === 'agent').map((one) => ({ id: one.id, text: one.text, createdAt: one.createdAt })),
      },
    ]
  }, [memories.data?.memories, profile?.name])

  // The row is the truth; a newer event may still say `running`. When the
  // stream missed the end of a round, only the row knows.
  const serverTask = detail.data?.task ?? null
  const serverAt = serverTask?.updatedAt ? Date.parse(serverTask.updatedAt) : 0
  const eventAt = stream.view.lastTs ? Date.parse(stream.view.lastTs) : 0
  const status =
    stream.view.status && eventAt > serverAt
      ? stream.view.status
      : (serverTask?.status ?? stream.view.status)
  const running = status === 'running' || status === 'queued'
  const watching = running || status === 'waiting_user'
  // Idle pages do not need a request a second; the stream already carries the run.
  const activityOn = running || Boolean(statusOpen)
  const activity = useAgentActivity(activityOn)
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
  const liveSteps = (liveRound?.process?.steps ?? []).filter((step) => step.key !== 'reasoning').slice(-8).map((step) => ({ key: step.key, text: step.text }))
  const activeActivity = activityData?.roundId && activityData.roundId === view.liveRoundId ? activityData : null
  const steps = activeActivity?.steps.length
    ? activeActivity.steps.map((step, index) => ({ key: `${index}-${step.at}`, text: activityText(step.kind as ToolCategory, activityTarget(step.target)) }))
    : liveSteps
  const runningTasks = (taskCards.data ?? []).filter((task) => ['running', 'waiting_user', 'queued'].includes(task.status))
  const panelTasks = activeActivity?.tasks.length
    ? activeActivity.tasks
    : runningTasks.map((task) => ({ id: task.id, title: task.title || '任务', status: task.status, progress: 0 }))
  const liveStep = running ? (steps.at(-1)?.text ?? null) : null
  const batch = activityData?.batch ?? null
  const background = batch && batch.total > batch.done ? `正在后台处理 ${batch.total} 件事（已完成 ${batch.done}/${batch.total}）` : null
  const quota = activityData?.quota ?? null
  const quotaText = quota?.paused ? `到了用量上限（${new Date(quota.resetsAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 恢复）` : null
  const lastFinishedAt = [...rounds].reverse().find((round) => round.finishedAt)?.finishedAt ?? null
  const failedRound = !running ? ([...rounds].reverse().find((round) => round.status === 'failed') ?? null) : null
  const liveClip = resolveClip(profile?.clips ?? [], view.clip?.name ?? null)
  const [clipDone, setClipDone] = useState(false)
  useEffect(() => setClipDone(false), [view.clip?.name])
  // One source with the sidebar: this run's status first, then the account-wide
  // live state (a side chat may be running while this page is idle).
  const state = status === 'waiting_user'
    ? 'waiting'
    : running
      ? 'working'
      : ((activityData?.state as AgentState | undefined) ?? agentStateFrom(status, view.state !== 'unknown' ? view.state : profile?.state))
  const clips = profile?.clips ?? []
  const fallbackClip =
    state === 'working' || state === 'thinking'
      ? clips.find((clip) => clip.name.startsWith('work') || clip.name.startsWith('think'))
      : state === 'speaking'
        ? clips.find((clip) => clip.name.startsWith('speak'))
        : state === 'waiting'
          ? clips.find((clip) => clip.name.startsWith('wait'))
          : state === 'sleeping'
            ? clips.find((clip) => clip.name.startsWith('signature'))
            : clips.find((clip) => clip.name.startsWith('idle'))

  useBrowserNotifications(notifications.data?.notifications, taskId, (id) => navigate(`/t/${id}`))
  useEffect(() => {
    document.title = profile ? `${profile.name} · 噜噜` : '噜噜'
  }, [profile])
  useEffect(() => {
    if (taskId) void client.invalidateQueries({ queryKey: tasksKey })
  }, [taskId, client])

  const send = async (text: string, files: File[], clientId = newClientId()): Promise<void> => {
    if (!taskId) return
    // A side chat may still be starting: the reader is already on their way
    // there, so the message belongs to it, not to this conversation.
    const target = (await pendingSideChat()) ?? taskId
    const attachments = await uploadMissing(files, new Map(), async (file) => (await uploadToTask(target, [file]))[0], () => {})
    await api(`/api/tasks/${encodeURIComponent(target)}/messages`, { method: 'POST', body: { text, typing: typing.recent(), ...(attachments.length ? { attachments } : {}) } })
    typing(false)
    void client.invalidateQueries({ queryKey: tasksKey })
  }

  const stop = (): void => {
    if (!taskId) return
    void api(`/api/tasks/${encodeURIComponent(taskId)}/stop`, { method: 'POST', body: {} }).catch((failure) => {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    })
  }

  const newSideChat = async (): Promise<void> => {
    try {
      await startSideChat(navigate, async () => (await createSide.mutateAsync()).chat.id)
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    }
  }

  const sidebar = (
    <AgentSidebar
      agent={profile ?? undefined}
      pending={agent.isPending}
      active="main"
      sideChats={chats.data ?? []}
      activeSideId={null}
      activeTaskId={null}
      tasks={taskCards.data ?? []}
      tasksPending={taskCards.isPending}
      state={state}
      onNewSideChat={() => void newSideChat()}
      {...(mobile ? { onPick: () => navigate('/') } : {})}
    />
  )

  // The conversation frame stays while offline; only the data is missing.
  const offlineFrame = (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <Mark />
        <span className="text-sm font-medium">对话</span>
      </header>
      <div className="min-h-0 flex-1" />
    </div>
  )
  const offlinePage = mobile ? (
    <div className="flex h-dvh flex-col">
      <div className="min-h-0 flex-1">{offlineFrame}</div>
      <MobileTabs active="chat" />
    </div>
  ) : (
    <div className="flex h-dvh">
      <aside className="w-64 shrink-0 border-r">{sidebar}</aside>
      <main className="min-w-0 flex-1">{offlineFrame}</main>
    </div>
  )

  const transport = agent.isError && (isApiError(agent.error, 'network') || isApiError(agent.error, 'api_down') || isApiError(agent.error, 'timeout'))
  if (agent.isError && !transport) return <ErrorState error={agent.error} onRetry={() => void agent.refetch()} />
  // Nothing cached: a bare frame, not shimmer that reads as loading. With data,
  // the normal conversation below just keeps what it had.
  if (transport && (!profile || !mainChatId)) return offlinePage
  if ((agent.isPending && !transport) || !profile || !mainChatId) {
    if (typeof navigator !== 'undefined' && !navigator.onLine && !profile) return offlinePage
    return <PageLoading className="h-dvh" />
  }

  if (pets.data && !profile.activePet && petList.length === 0) return <Navigate to="/welcome" replace />

  if (section) {
    const content =
      section === 'memory' ? (
        <MemoryPage
          groups={memoryGroups}
          onDelete={async (_group, id) => {
            await deleteMemory.mutateAsync(id)
          }}
          onClear={async (group) => {
            await clearMemories.mutateAsync(group === 'about' ? 'about_me' : 'agent')
          }}
        />
      ) : (
        <AgentSettingsPage
          pets={pets.data ?? []}
          initial={{ name: profile.name, persona: profile.persona }}
          activePetId={profile.activePet?.id ?? null}
          onPickPet={async (petId) => {
            const pet = pets.data?.find((one) => one.id === petId)
            if (pet) {
              const face: WirePet = { id: pet.id, name: pet.name, portrait: pet.portrait ?? null, portraitSmall: pet.portraitSmall ?? null }
              client.setQueryData<WireOverview>(overviewKey, (old) =>
                old ? { ...old, agent: { ...old.agent, activePetId: pet.id, pet: face } } : old,
              )
            }
            try {
              await updateAgent.mutateAsync({ activePetId: petId })
            } catch (failure) {
              await agent.refetch()
              throw failure
            }
          }}
          onSave={async (next: AgentSettings) => {
            await updateAgent.mutateAsync(next)
            if (window.history.state?.idx > 0) navigate(-1)
            else navigate('/')
          }}
        />
      )
    if (mobile) {
      return (
        <div className="flex h-dvh flex-col">
          <div className="min-h-0 flex-1">{content}</div>
          <MobileTabs active="me" />
        </div>
      )
    }
    return (
      <div className="flex h-dvh">
        <aside className="w-64 shrink-0 border-r">{sidebar}</aside>
        <main className="min-w-0 flex-1">{content}</main>
      </div>
    )
  }

  const conversation = (
    <Conversation
      key={taskId}
      name={profile.name}
      portrait={profile.portrait}
      portraitSmall={profile.portraitSmall}
      state={state}
      liveStep={liveStep}
      background={background}
      quotaText={quotaText}
      tool={(view.tool as typeof profile.tool) ?? profile.tool}
      target={view.target}
      startedAt={liveRound?.user?.at ?? liveRound?.at ?? null}
      seen={stream.view.seen?.at ?? null}
      onTyping={typing}
      onOpenStatus={() => setStatusOpen((value) => !value)}
      statusPanel={
        statusOpen ? (
          <StatusPanel
            mobile={mobile}
            state={state}
            tool={(view.tool as typeof profile.tool) ?? profile.tool}
            target={view.target}
            running={running}
            steps={steps}
            tasks={panelTasks}
            batch={batch}
            quota={quota}
            onStopAll={() => {
              void api('/api/agent/tasks/stop', { method: 'POST', body: {} }).then(() => client.invalidateQueries({ queryKey: overviewKey }))
            }}
            lastFinishedAt={lastFinishedAt}
            failedRound={failedRound}
            onStop={stop}
            onRetry={() => void send('重试上一轮', [])}
            onStopTask={(id) => {
              void api(`/api/tasks/${encodeURIComponent(id)}/stop`, { method: 'POST', body: {} }).then(() => client.invalidateQueries({ queryKey: overviewKey }))
            }}
            onClose={() => setStatusOpen(false)}
          />
        ) : null
      }
      clip={petTap.clip ?? (view.clipMode === 'once' && clipDone ? (fallbackClip ?? null) : (liveClip ?? fallbackClip ?? null))}
      clipMode={petTap.clip ? 'once' : view.clipMode}
      onClipEnd={() => {
        if (petTap.clip) petTap.end()
        else setClipDone(true)
      }}
      onTap={petTap.tap}
      clipToken={petTap.token}
      rounds={view.ask ? rounds.map((round) => ({ ...round, bubbles: round.bubbles.filter((bubble) => bubble.kind !== 'ask' || bubble.questionId !== view.ask!.questionId) })) : rounds}
      liveRoundId={view.liveRoundId}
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
      onAnswer={async (text) => send(text, [])}
      onNewSideChat={newSideChat}
      onStop={stop}
      onRetry={() => void send('重试上一轮', [])}
      onSend={send}
      share={<ShareDialog taskId={mainChatId} owner />}
      taskId={mainChatId}
      unread={boundary?.unread ?? 0}
      firstUnreadRoundId={boundary?.firstUnreadRoundId ?? null}
      onLoadUnread={loadUnread}
      pet={profile.activePet ? { name: profile.activePet.name, portrait: profile.activePet.portraitSmall ?? profile.activePet.portrait } : null}
      empty={
        profile.activePet ? (
          <div className="text-center text-sm text-muted-foreground">和{profile.name}说点什么吧</div>
        ) : petList.length > 0 ? (
          <div className="mx-auto max-w-md space-y-3 py-6">
            <p className="text-center text-sm text-muted-foreground">先挑一只噜噜，它就是你的样子</p>
            <div className="grid grid-cols-4 gap-2">
              {petList.map((pet) => (
                <button key={pet.id} type="button" onClick={() => void updateAgent.mutateAsync({ activePetId: pet.id, name: profile.name === '小助手' || profile.name === '噜噜' ? pet.name : profile.name })} aria-label={pet.name}>
                  <img src={pet.portraitSmall ?? pet.portrait ?? ''} alt={pet.name} className="aspect-square w-full rounded-lg border object-cover" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-lg space-y-4 py-6">
            <p className="text-center text-sm text-muted-foreground">先挑一只噜噜，它就是你的样子</p>
            <StarterPicker onPicked={(pet) => void updateAgent.mutateAsync({ activePetId: pet.id, name: profile.name === '小助手' || profile.name === '噜噜' ? pet.name : profile.name })} />
          </div>
        )
      }
    />
  )

  if (mobile) {
    return (
      <div className="flex h-dvh flex-col">
        <div className="min-h-0 flex-1">{conversation}</div>
        <MobileTabs active="chat" />
        {page && <AgentPagePanel page={page} onClose={() => setPage(null)} />}
        {file && <FilePanelProxy file={file} taskId={taskId} onClose={() => setFile(null)} />}
      </div>
    )
  }

  return (
    <div className="flex h-dvh">
      <aside className="w-64 shrink-0 border-l-0 border-r">{sidebar}</aside>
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
  )
}

function AgentPagePanel({ page, onClose }: { page: PageRef; onClose: () => void }) {
  return <PagePanel pageId={page.id} initial={page} onClose={onClose} />
}

import { FilePanel, type OpenedFile } from './file-panel'

function FilePanelProxy({ file, taskId, onClose }: { file: OpenedFile; taskId: string | null; onClose: () => void }) {
  return <FilePanel file={file} taskId={taskId} onClose={onClose} />
}
