import { useQueryClient } from '@tanstack/react-query'
import { BookmarkPlus, CalendarClock, Eye, Folders, Gift, Hand, Menu, MoreHorizontal, PanelLeftOpen, PanelRightClose, PanelRightOpen, Play, Trash } from '@/components/icons'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import type { PanelImperativeHandle } from 'react-resizable-panels'
import { toast } from 'sonner'

import { Mark } from '@/components/brand'
import { DesktopLayout } from '@/components/desktop-layout'
import { ErrorState } from '@/components/error-state'
import { Retryable } from '@/components/lazy-route'
import { StatusLabel } from '@/components/status'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMe } from '@/features/auth/session'
import { AskDock } from '@/features/chat/ask-dock'
import { PinnedPlan } from '@/features/chat/pinned-plan'
import { Thread } from '@/features/chat/thread'
import { ProjectIcon } from '@/features/projects/project-icon'
import { TaskContext, type Surface, type TaskContextValue } from '@/features/chat/task-context'
import { followedSurface, type Followed } from '@/features/computer/follow'
import { timeAt, timelineModel, workedUntil } from '@/features/computer/timeline-model'
import { ShareDialog } from '@/features/share/share-dialog'
import { useBackgroundTaskToasts } from '@/features/tasks/finish-toasts'
import { AgentRail } from '@/features/agents/agent-rail'
import { clearSideChat, startSideChat } from '@/features/agents/open-side'
import { useAgent, useAgentActivity, useAgentChats, overviewKey } from '@/features/agents/data'
import { activityTarget, activityText, agentStateFrom, sideChatName, type AgentState, type ToolCategory } from '@/features/agents/model'
import { AgentStage } from '@/features/agents/avatar'
import { usePets } from '@/features/pets/data'
import { usePetTap } from '@/features/pets/sound'
import { SaveTemplateDialog } from '@/features/templates/save-template-dialog'
import { TemplateCards } from '@/features/templates/template-cards'
import { useUseTemplate } from '@/features/templates/data'
import { ScheduleDialog } from '@/features/scheduled/schedule-dialog'
import { WorkspaceDeleteDialog } from './workspace-delete-dialog'
import { WorkspaceMobile } from './workspace-mobile'
import { useBrowserNotifications, useNotifications } from '@/features/notifications/data'
import {
  tasksKey,
  uploadToTask,
  useDeleteTask,
  useProjects,
  useTaskAction,
  useTaskDetail,
  useTasks,
  useWarmTask,
  useUnreadBoundary,
  type UnreadBoundary,
} from '@/features/tasks/queries'
import { useIsMobile } from '@/hooks/use-media'
import { useTyping } from '@/hooks/use-typing'
import { useNow } from '@/hooks/use-now'
import { useTaskStream } from '@/hooks/use-task-stream'
import { startDirect } from '@/lib/direct'
import { api, isApiError } from '@/lib/api'
import { setComputerOpen, useComputerOpen } from '@/lib/computer-pref'
import { useShowToolDetails } from '@/lib/display-prefs'
import { describeError } from '@/lib/errors'
import { newClientId } from '@/lib/pending-send'
import { formatDuration } from '@/lib/format'
import { MAX_PICKS, pickLabel, picksBlock, type PreviewPick } from '@/lib/pick'
import { stoppedSteps } from '@/lib/stopped'
import { foldEvents } from '@/lib/task-view'
import { toThreadMessages } from '@/lib/thread-messages'
import { uploadMissing } from '@/lib/upload'
import { taskTitle, type TaskStatus, type Template } from '@/lib/types'
import { cn } from '@/lib/utils'

import { StatusBanner } from './status-banner'

const loadComputerPanel = () => import('@/features/computer/computer-panel').then((m) => ({ default: m.ComputerPanel }))

type MobileTab = 'tasks' | 'chat' | 'computer' | 'pets'

const SURFACE_HINT: Record<Surface, string> = { terminal: '终端', browser: '浏览器', files: '文件', preview: '预览' }
/** Nothing new for this long while running means the stream lost events. */
const LIVE_STALE_MS = 30_000
export function WorkspacePage() {
  const { taskId = null } = useParams()
  // /side/new is the landing spot until the API answers with the real id.
  const creating = taskId === 'new'
  const liveId = creating ? null : taskId
  const typing = useTyping(liveId)
  const navigate = useNavigate()
  const location = useLocation()
  const sideRoute = location.pathname.startsWith('/side/')
  const isMobile = useIsMobile()
  const client = useQueryClient()
  const tasks = useTasks()
  const me = useMe()
  const projects = useProjects()
  // Status queries are the truth after a reconnect, a wake-up, or a watchdog;
  // the stream only fills in the detail.
  const syncStatus = useCallback(() => {
    if (!liveId) return
    void client.invalidateQueries({ queryKey: ['task', liveId] })
    void client.invalidateQueries({ queryKey: tasksKey })
    void client.invalidateQueries({ queryKey: overviewKey })
  }, [client, liveId])
  const stream = useTaskStream(liveId, { onSync: syncStatus })
  useEffect(() => {
    if (liveId) clearSideChat(liveId)
  }, [liveId])
  const action = useTaskAction()
  const deleteTask = useDeleteTask()
  const useTemplate = useUseTemplate()
  const notifications = useNotifications()
  const agent = useAgent()
  const chats = useAgentChats()
  const pets = usePets()

  const [search] = useSearchParams()
  const [newTaskProjectId, setNewTaskProjectId] = useState<string | null>(search.get('project'))
  const [cursor, setCursor] = useState<number | null>(null)
  const [surface, setSurface] = useState<Surface>('terminal')
  const [focusPath, setFocusPath] = useState<string | null>(null)
  const [mobileTab, setMobileTab] = useState<MobileTab>('chat')
  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [rightCollapsed, setRightCollapsed] = useState(false)
  const [computerMounted, setComputerMounted] = useState(false)
  const [hint, setHint] = useState<Followed | null>(null)
  const computerOpen = useComputerOpen()
  const [draft, setDraft] = useState<{ text: string; seq: number } | null>(null)
  const [picks, setPicks] = useState<PreviewPick[]>([])
  const [composerFocus, setComposerFocus] = useState(0)
  const [slot, setSlot] = useState<{ title: string; files: File[] } | null>(null)
  const [sendProgress, setSendProgress] = useState<{ done: number; total: number; name: string } | null>(null)
  const sentUploads = useRef(new Map<File, string>())
  const sendingRef = useRef(false)
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false)
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const leftRef = useRef<PanelImperativeHandle | null>(null)
  const rightRef = useRef<PanelImperativeHandle | null>(null)

  useBrowserNotifications(notifications.data?.notifications, liveId, (id) => navigate(`/t/${id}`))
  useEffect(() => {
    void startDirect()
  }, [])
  // Phones start on the chat tab; the terminal/files bundle only loads when the
  // computer tab is first opened.
  useEffect(() => {
    if (mobileTab === 'computer') setComputerMounted(true)
  }, [mobileTab])
  useEffect(() => {
    setCursor(null)
    setFocusPath(null)
    if (liveId) void client.invalidateQueries({ queryKey: tasksKey })
  }, [liveId, client])
  useEffect(() => {
    sentUploads.current.clear()
  }, [liveId])
  useEffect(() => {
    if (!liveId) setNewTaskProjectId(search.get('project'))
  }, [search, liveId])

  useEffect(() => {
    setDraft(null)
    setSlot(null)
    setPicks([])
  }, [liveId])

  // ⌘K / Ctrl+K: new task.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        navigate('/')
        setMobileTab('chat')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  const view = useMemo(
    () => (cursor === null ? stream.view : foldEvents(stream.events, cursor)),
    // stream.events is a new array per version
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cursor, stream.view, stream.version],
  )
  const replaying = cursor !== null
  const turnCount = view.turns.filter((turn) => turn.user).length
  const attachmentCount = view.turns.reduce((count, turn) => count + (turn.user?.attachments.length ?? 0), 0)
  const task = tasks.data?.find((t) => t.id === liveId) ?? null
  const boundary = useUnreadBoundary<UnreadBoundary>(liveId ?? '', async () => api<UnreadBoundary>(`/api/tasks/${encodeURIComponent(liveId ?? '')}?peek=1`), sideRoute && !!liveId)
  const detail = useTaskDetail(liveId, sideRoute ? (boundary?.readAt ?? null) : null, sideRoute ? boundary !== null : true)
  useWarmTask(liveId)
  const serverTask = detail.data?.task ?? task
  // A fresh side chat starts as a finished task row with no events; claiming
  // "已完成" before anything ran reads wrong.
  const hasRun = view.lastSeq > 0
  // The row is the truth; events only win while they are newer than it. A
  // round that ended while the stream was away leaves the fold on "running"
  // with no terminal event of its own.
  const serverAt = serverTask?.updatedAt ? Date.parse(serverTask.updatedAt) : 0
  const eventAt = view.lastTs ? Date.parse(view.lastTs) : 0
  const status: TaskStatus | null = hasRun
    ? view.status && eventAt > serverAt
      ? view.status
      : ((serverTask?.status ?? null) as TaskStatus | null) ?? view.status
    : null
  const liveTask = status === 'running' || status === 'queued' || status === 'waiting_user'
  const working = status === 'running' || status === 'queued' || status === 'waiting_user'
  // A queued task has not started thinking; the queue banner says what is happening.
  const running = !replaying && (status === 'running' || status === 'queued')
  const thinking = running && status !== 'queued'
  const watching = status === 'running' || status === 'queued'
  // A lost event must not freeze the header; refetch the row and resume
  // reading from the last seq after a quiet spell.
  useEffect(() => {
    if (!liveId || !watching) return
    const timer = window.setInterval(() => {
      if (Date.now() - stream.touchedAt() < LIVE_STALE_MS) return
      stream.resync()
    }, 5_000)
    return () => window.clearInterval(timer)
  }, [liveId, watching, stream.resync, stream.touchedAt])
  const activityOn = status === 'running' || status === 'queued'
  const activity = useAgentActivity(activityOn)
  const activityData = activityOn ? activity.data : undefined
  const railState = status === 'waiting_user'
    ? 'waiting'
    : running
      ? 'working'
      : ((activityData?.state as AgentState | undefined) ?? agentStateFrom(status, agent.data?.state as AgentState | undefined))
  const showDetails = useShowToolDetails()
  // Process headers report worked time, the same slices the replay clock uses.
  const turnDurations = useMemo(() => {
    if (stream.events.length === 0) return []
    const windows = timelineModel(stream.events, [], Date.now()).windows
    const endOf = (index: number): number => view.turns[index + 1]?.user?.seq ?? stream.view.lastSeq
    return view.turns.map((turn, index) => {
      const seqs = turn.parts.map((part) => (part.kind === 'tool' ? view.tools[part.callId]?.seq : part.kind === 'text' ? part.seq : undefined)).filter((seq): seq is number => typeof seq === 'number')
      const start = Math.min(turn.user?.seq ?? Number.POSITIVE_INFINITY, ...seqs)
      if (!Number.isFinite(start)) return 0
      return Math.max(0, workedUntil(windows, timeAt(stream.events, endOf(index))) - workedUntil(windows, timeAt(stream.events, start)))
    })
    // view.tools is stable per event batch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, stream.events, stream.view.lastSeq])
  const messages = useMemo(() => toThreadMessages(view, thinking, showDetails, turnDurations), [view, thinking, showDetails, turnDurations])
  // The stream hydrates its own history; wait for it instead of paging again.
  const viewRef = useRef(view)
  viewRef.current = view
  const streamStateRef = useRef(stream.state)
  streamStateRef.current = stream.state
  const loadUnread = useCallback(async () => {
    const at = boundary?.firstUnreadAt ? Date.parse(boundary.firstUnreadAt) : Number.NaN
    if (!Number.isFinite(at)) return
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (viewRef.current.turns.some((turn) => turn.parts.length > 0 && Date.parse(turn.ts) >= at)) return
      if (streamStateRef.current !== 'loading') stream.resync()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
    throw new Error('未读消息没加载出来')
  }, [boundary?.firstUnreadAt, stream])
  const now = useNow(status === 'running', 1000)
  // The header uses the same name the sidebar shows, number included.
  const sideChat = (chats.data ?? []).find((chat) => chat.id === taskId)
  const title = creating
    ? '新旁聊'
    : sideRoute
    ? (task?.title || sideChatName(sideChat, chats.data ?? []))
    : task
      ? taskTitle(task)
      : view.prompt
        ? taskTitle({ prompt: view.prompt, title: null })
        : ''
  const lastStep = activityData?.steps.at(-1)
  const liveStep = lastStep ? activityText(lastStep.kind as ToolCategory, activityTarget(lastStep.target)) : null
  const activePet = pets.data?.find((one) => one.id === agent.data?.activePetId) ?? null
  const petTap = usePetTap(activePet?.clips ?? [])
  // The pets list is a second query; the overview row still names the pet
  // when that list is slow or broken, and either portrait beats an empty ring.
  const petPortrait = activePet?.portraitSmall ?? activePet?.portrait ?? agent.data?.pet?.portraitSmall ?? agent.data?.pet?.portrait ?? null
  const petName = activePet?.name ?? agent.data?.pet?.name ?? '噜噜'
  const pet = agent.data?.pet ? { name: agent.data.pet.name, portrait: agent.data.pet.portraitSmall ?? agent.data.pet.portrait ?? null } : null
  const started = task?.createdAt ? Date.parse(task.createdAt) : view.firstTs ? Date.parse(view.firstTs) : null
  const ended = task?.finishedAt ? Date.parse(task.finishedAt) : status === 'running' ? now : view.lastTs ? Date.parse(view.lastTs) : null
  const elapsed = started && ended ? ended - started : null

  const openTask = useCallback((id: string) => navigate(`/t/${id}`), [navigate])
  useBackgroundTaskToasts(tasks.data, liveId, openTask)

  useEffect(() => {
    document.title = liveId && title ? `${title} · 噜噜` : '噜噜'
  }, [liveId, title])

  // The computer stays collapsed unless this device asked otherwise.
  useEffect(() => {
    if (isMobile) return
    const frame = requestAnimationFrame(() => {
      const panel = rightRef.current
      if (!panel) return
      try {
        if (computerOpen && panel.isCollapsed()) panel.expand()
        else if (!computerOpen && !panel.isCollapsed()) panel.collapse()
      } catch {
        // The group has not registered the panel yet; the next switch retries.
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [computerOpen, isMobile])

  // The computer follows the agent until the user picks a tab themselves.
  const following = useRef(true)
  useEffect(() => {
    following.current = true
  }, [liveId])
  const followed = followedSurface(view)
  useEffect(() => {
    if (!following.current || !followed) return
    setSurface(followed.surface)
    if (followed.path) setFocusPath(followed.path)
  }, [followed?.surface, followed?.path, liveId])

  // The first time the agent uses a surface, offer a one-click way in instead
  // of opening the panel under the user.
  const hinted = useRef(new Set<string>())
  useEffect(() => {
    setHint(null)
  }, [liveId])
  useEffect(() => {
    if (!followed || !taskId || replaying) return
    const key = `${liveId}:${followed.surface}`
    if (hinted.current.has(key)) return
    hinted.current.add(key)
    setHint(followed)
  }, [followed?.surface, followed?.path, liveId, replaying])
  const pickSurface = useCallback((next: Surface) => {
    following.current = false
    setSurface(next)
  }, [])

  const openSurface = useCallback(
    (next: Surface, path?: string) => {
      following.current = false
      setSurface(next)
      if (path) setFocusPath(path)
      if (isMobile) {
        setComputerMounted(true)
        setMobileTab('computer')
      } else if (rightRef.current?.isCollapsed()) rightRef.current.expand()
      if (!isMobile) setComputerOpen(true)
      setHint(null)
    },
    [isMobile],
  )

  const addPick = useCallback(
    (pick: PreviewPick) => {
      setPicks((previous) => {
        if (previous.length >= MAX_PICKS) {
          toast(`最多一次带 ${MAX_PICKS} 个元素`, { description: '先删掉一个再选' })
          return previous
        }
        return [...previous, pick]
      })
      setComposerFocus((value) => value + 1)
      if (window.matchMedia('(max-width: 767px)').matches) setMobileTab('chat')
    },
    [isMobile],
  )

  const send = useCallback(
    async (text: string, files: File[], clientId = newClientId()) => {
      if (sendingRef.current) return
      sendingRef.current = true
      let sent = false
      const withPicks = picks.length > 0 ? `${text || '改一下选中的元素'}\n\n${picksBlock(picks)}` : text
      try {
        // A fresh side chat has no id yet; the page was already swapped.
        const targetId = liveId ?? (await startSideChat(navigate))
        const picked = [...files, ...(slot?.files ?? [])]
        const attachments = await uploadMissing(
          picked,
          sentUploads.current,
          async (file) => (await uploadToTask(targetId, [file]))[0],
          (done, total, name) => setSendProgress({ done, total, name }),
        )
        await action.mutateAsync({ taskId: targetId, action: 'messages', body: { text: withPicks, typing: typing.recent(), ...(attachments.length ? { attachments } : {}) } })
        typing(false)
        sent = true
      } catch (failure) {
        throw failure
      } finally {
        sendingRef.current = false
        setSendProgress(null)
        if (sent) {
          sentUploads.current.clear()
          setPicks([])
        }
      }
    },
    [liveId, slot, picks, action, navigate, typing],
  )

  const stop = useCallback(async () => {
    if (!liveId) return
    try {
      await action.mutateAsync({ taskId: liveId, action: 'stop' })
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(`没能停止：${copy.title}`, { description: copy.hint })
    }
  }, [liveId, action])

  const resume = useCallback(async () => {
    if (!liveId) return
    try {
      await action.mutateAsync({ taskId: liveId, action: 'continue' })
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(`没能继续：${copy.title}`, { description: copy.hint })
    }
  }, [liveId, action])

  const restart = useCallback(async () => {
    if (!liveId) return
    try {
      const fresh = await api<{ task: { id: string } }>(`/api/tasks/${encodeURIComponent(liveId)}/retry`, { method: 'POST', body: {} })
      toast('重新开始了，原来的文件都带过来了')
      navigate(`/t/${fresh.task.id}`)
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(`没能重来：${copy.title}`, { description: copy.hint })
    }
  }, [liveId, navigate])

  // A normally completed turn may leave plan steps unticked; only a run that
  // really stopped keeps the carry-on strip.
  const unfinishedSteps = stoppedSteps(status, view.plan)
  const carryOn = useCallback(async () => {
    try {
      await send('继续完成计划里剩下的步骤', [])
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    }
  }, [send])

  const projectRole = task?.projectId ? projects.data?.find((project) => project.id === task.projectId)?.role ?? null : null
  const canSaveToProject = !!liveId && !!projectRole && projectRole !== 'read'

  const canShare = !!liveId && (detail.data?.canEdit ?? (!projects.isPending && (task?.owner === me.data?.username || projectRole !== 'read')))
  const ownerName = typeof task?.owner === 'string' ? task.owner : task?.owner?.username
  const canToMain = sideRoute && task?.kind !== 'task' && (ownerName === undefined || ownerName === me.data?.username)
  const context: TaskContextValue = useMemo(
    () => ({
      taskId: liveId,
      view,
      replaying,
      running,
      projectId: task?.projectId ?? null,
      canSaveToProject,
      toMain: async (roundId: string) => {
        if (!liveId) return
        try {
          await api(`/api/tasks/${encodeURIComponent(liveId)}/to-main`, { method: 'POST', body: { roundId } })
          toast.success('已发到主对话')
        } catch (failure) {
          const copy = describeError(failure)
          toast.error(copy.title, { description: copy.hint })
        }
      },
      canToMain,
      openSurface,
      answer: async (text: string) => {
        if (!liveId) return
        await action.mutateAsync({ taskId: liveId, action: 'messages', body: { text } })
      },
      saveToProject: async (deliverableId: string) => {
        if (!liveId) return
        try {
          const saved = await api<{ path: string }>(
            `/api/tasks/${encodeURIComponent(liveId)}/deliverables/${encodeURIComponent(deliverableId)}/save-to-project`,
            { method: 'POST', body: {} },
          )
          toast.success(`已存到项目资料：${saved.path}`)
        } catch (failure) {
          const copy = describeError(failure)
          toast.error(copy.title, { description: copy.hint })
        }
      },
      pet,
      mintPreview: async () => {
        if (!liveId) return false
        try {
          const minted = await api<{ url: string }>(`/api/tasks/${encodeURIComponent(liveId)}/preview`, { method: 'POST', body: {} })
          window.open(minted.url, '_blank', 'noopener')
          return true
        } catch (failure) {
          const copy = describeError(failure)
          toast.error(copy.title, { description: copy.hint })
          return false
        }
      },
    }),
    [liveId, view, replaying, running, task?.projectId, canToMain, canSaveToProject, openSurface, action, pet],
  )

  // A new side chat has no id yet; both states ask for something else.
  const sideIdle = sideRoute && !hasRun
  const placeholder = sideIdle
    ? `让${pet?.name ?? '它'}另外做件事`
    : !liveId
      ? isMobile ? '说点什么' : '说点什么，或者让我帮你做'
    : status === 'waiting_user'
      ? '回答噜噜的问题'
      : working
        ? isMobile ? '插话或追问' : '插话或追问，噜噜下一步就会看到'
        : isMobile ? '继续追问' : '继续追问，会在同一个工作区接着做'

  const asking = !replaying && status === 'waiting_user' && view.ask && !view.ask.answered ? view.ask : null
  const banner = (
    <>
      {!replaying && status === 'running' && <PinnedPlan steps={view.plan} />}
      <StatusBanner
        status={status}
        queuePosition={view.queuePosition ?? task?.queuePosition ?? null}
        seen={Boolean(view.seen)}
        replaying={replaying}
        liveTask={liveTask}
        streamState={liveId ? stream.state : 'idle'}
        unfinishedSteps={unfinishedSteps}
        onLive={() => setCursor(null)}
        onResume={() => void resume()}
        onRestart={() => void restart()}
        onCarryOn={() => void carryOn()}
      />
      {asking && (
        <AskDock
          key={asking.questionId}
          questionId={asking.questionId}
          question={asking.question}
          options={asking.options}
          mobile={isMobile}
          onAnswer={context.answer}
        />
      )}
    </>
  )

  const streamError =
    liveId && stream.state === 'failed' && stream.error && ['not_found', 'forbidden'].includes(stream.error.code) ? stream.error : null

  const chat = (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        {!isMobile && leftCollapsed && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" onClick={() => leftRef.current?.expand()} aria-label="展开任务栏">
                <PanelLeftOpen />
              </Button>
            </TooltipTrigger>
            <TooltipContent>展开任务栏</TooltipContent>
          </Tooltip>
        )}
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {(activePet || agent.data?.pet) && (
            <AgentStage
              clip={petTap.clip}
              mode={petTap.clip ? 'once' : 'loop'}
              portrait={petPortrait}
              name={petName}
              compact
              onTap={petTap.tap}
              token={petTap.token}
              onClipEnd={petTap.end}
              className="size-8 rounded-full"
            />
          )}
          <span className="flex min-w-0 flex-1 flex-col">
            <h1 className="truncate text-sm font-medium">{taskId ? title || '…' : '新任务'}</h1>
            {liveStep && <span className="truncate text-[11px] text-muted-foreground">{liveStep}</span>}
          </span>
          {taskId && <StatusLabel status={status} className="hidden shrink-0 sm:inline-flex" />}
          {taskId && view.takeover.active && (
            <span className="flex shrink-0 items-center gap-1 text-[11px] text-info">
              <Hand className="size-3" /> 你在操作浏览器
            </span>
          )}
          {taskId && hasRun && elapsed !== null && elapsed > 0 && (
            <span className="hidden shrink-0 font-mono text-[11px] text-muted-foreground sm:inline">{formatDuration(elapsed)}</span>
          )}
          {taskId && (stream.state === 'reconnecting' || stream.state === 'updating') && (
            <span className="flex shrink-0 items-center gap-1 text-[11px] text-info">
              <Spinner className="size-3" /> {stream.state === 'updating' ? '更新中' : '重连中'}
            </span>
          )}
        </div>
        {hint && (isMobile || rightCollapsed) && (
          <Button
            variant="outline"
            size="sm"
            className="h-7 max-w-44 shrink-0 gap-1.5 rounded-full px-2.5 text-[11px] font-normal"
            onClick={() => openSurface(hint.surface, hint.path ?? undefined)}
          >
            <Eye className="size-3.5" />
            <span className="truncate">{liveTask ? `正在用${SURFACE_HINT[hint.surface]} · 查看` : `查看${SURFACE_HINT[hint.surface]}`}</span>
          </Button>
        )}
        {isMobile && (
          <Button
            variant="ghost"
            size="icon"
            className="size-9 shrink-0 text-muted-foreground"
            onClick={() => {
              setComputerMounted(true)
              setMobileTab('computer')
            }}
            aria-label="电脑"
          >
            <Folders className="size-4" />
          </Button>
        )}
        {canShare && liveId && (
          <div className="hidden sm:block">
            <ShareDialog key={liveId} taskId={liveId} owner={task?.owner === me.data?.username} />
          </div>
        )}
        {taskId && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-label="更多">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {(status === 'failed' || status === 'interrupted' || status === 'cancelled') && (
                <DropdownMenuItem onSelect={() => void resume()}>
                  <Play /> 继续任务
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setScheduleOpen(true)}>
                <CalendarClock /> 设为定时
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSaveTemplateOpen(true)}>
                <BookmarkPlus /> 存为模板
              </DropdownMenuItem>
              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteOpen(true)}>
                <Trash /> 删除任务
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!isMobile && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground"
                onClick={() => {
                  const next = !computerOpen
                  setComputerOpen(next)
                  if (next) setHint(null)
                }}
                aria-label={computerOpen ? '收起电脑面板' : '展开电脑面板'}
              >
                {computerOpen ? <PanelRightClose /> : <PanelRightOpen />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{computerOpen ? '收起噜噜的电脑' : '展开噜噜的电脑'}</TooltipContent>
          </Tooltip>
        )}
      </header>
      <WorkspaceDeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        turns={turnCount}
        attachments={attachmentCount}
        deliverables={view.deliverables.length}
        deleting={deleteTask.isPending}
        onConfirm={() => {
          if (!liveId) return
          deleteTask.mutate(liveId, {
            onSuccess: () => {
              toast.success('已删除')
              navigate('/')
            },
            onError: (error) => toast.error(describeError(error).title, { description: describeError(error).hint }),
          })
        }}
      />
      <div className="min-h-0 flex-1">
        {streamError ? (
          <ErrorState error={streamError} onRetry={() => navigate('/')} />
        ) : liveId && stream.state === 'loading' && messages.length === 0 ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner /> 正在载入任务…
          </div>
        ) : (
          <TaskContext.Provider value={context}>
            <Thread
              key={sideRoute ? 'side' : (taskId ?? 'new')}
              messages={messages}
              working={!replaying && working}
              readOnly={replaying}
              placeholder={placeholder}
              onSend={send}
              onTyping={typing}
              onStop={stop}
              autoFocus={!isMobile}
              draftKey={liveId ?? 'new'}
              sendProgress={sendProgress}
              unread={sideRoute ? (boundary?.unread ?? 0) : 0}
              firstUnreadAt={sideRoute ? (boundary?.firstUnreadAt ?? null) : null}
              onLoadUnread={sideRoute ? loadUnread : undefined}
              banner={banner}
              composerPicks={picks.map((pick, index) => ({
                key: `${pick.selector}-${index}`,
                label: pickLabel(pick),
                onRemove: () => setPicks((previous) => previous.filter((_, i) => i !== index)),
              }))}
              composerFocus={composerFocus}
              composerLeading={
                !sideRoute && (projects.data?.length ?? 0) > 0 ? (
                  <Select
                    value={newTaskProjectId ?? 'none'}
                    onValueChange={(value) => setNewTaskProjectId(value === 'none' ? null : value)}
                  >
                    <SelectTrigger size="sm" className="max-w-44 border-dashed text-xs text-muted-foreground" aria-label="放进项目">
                      <SelectValue placeholder="不放进项目" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">不放进项目</SelectItem>
                      {(projects.data ?? []).map((project) => (
                        <SelectItem key={project.id} value={project.id}>
                          <span className="flex items-center gap-2">
                            <ProjectIcon icon={project.icon} color={project.color} className="size-5 rounded" />
                            {project.name}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null
              }
              {...(sideRoute && messages.length === 0
                ? {
                    empty: (
                      <div className="flex flex-col items-center gap-3 pb-2">
                        <Mark className="size-9" />
                      </div>
                    ),
                  }
                : {})}
              {...(!sideRoute
                ? {
                    draft,
                    slot: slot?.title ?? null,
                    slotFiles: slot?.files ?? [],
                    onSlotFiles: (files: File[]) => setSlot((prev) => (prev ? { ...prev, files } : prev)),
                    empty: (
                      <div className="space-y-3 pb-2">
                        <Mark className="size-9" />
                        <h2 className="text-2xl font-semibold tracking-tight">今天要做点什么？</h2>
                      </div>
                    ),
                    extra: (
                      <TemplateCards
                        onPick={(template) => {
                          setSlot(template.slot ? { title: template.slot, files: [] } : null)
                          setDraft({ text: template.prompt, seq: Date.now() })
                          useTemplate.mutate(template.id)
                        }}
                      />
                    ),
                  }
                : {})}
            />
          </TaskContext.Provider>
        )}
      </div>
      {liveId && (
        <>
          <ScheduleDialog
            open={scheduleOpen}
            onOpenChange={setScheduleOpen}
            initialPrompt={task?.prompt ?? view.prompt ?? ''}
            initialTitle={title}
            sourceTaskId={liveId}
            onCreated={() => navigate('/scheduled')}
          />
          <SaveTemplateDialog
            open={saveTemplateOpen}
            onOpenChange={setSaveTemplateOpen}
            taskId={liveId}
            defaultTitle={title.slice(0, 80)}
          />
        </>
      )}
    </div>
  )

  const computer = !isMobile || computerMounted ? (
    <Retryable
      load={loadComputerPanel}
      fallback={
        <div className="grid h-full place-items-center border-l">
          <Spinner />
        </div>
      }
      taskId={liveId}
        view={view}
        events={stream.events}
        markers={stream.view.markers}
        cursor={cursor}
        onCursor={setCursor}
        surface={surface}
        onSurface={pickSurface}
        focusPath={focusPath}
        liveTask={liveTask}
        onPick={addPick}
        {...(!isMobile ? { onCollapse: () => rightRef.current?.collapse() } : {})}
    />
  ) : null
  const sidebar = (
    <AgentRail
      active={sideRoute ? 'other' : 'task'}
      activeTaskId={liveId}
      activeSideId={sideRoute && !creating ? taskId : null}
      state={railState}
      busy={running}
      waiting={status === 'waiting_user'}
      onPick={() => setMobileTab('chat')}
      {...(!isMobile ? { onCollapse: () => leftRef.current?.collapse() } : {})}
    />
  )

  useEffect(() => {
    if (status === 'done' || status === 'failed' || status === 'cancelled') void client.invalidateQueries({ queryKey: tasksKey })
  }, [status, client])

  if (isMobile) {
    return (
      <WorkspaceMobile
        chat={chat}
        computer={computer}
        tab={mobileTab}
        onTab={setMobileTab}
        active={location.state?.tab === 'me' ? 'me' : 'chat'}
      />
    )
  }

  return (
    <DesktopLayout
      leftRef={leftRef}
      rightRef={rightRef}
      onLeftResize={setLeftCollapsed}
      onRightResize={(collapsed) => {
        setRightCollapsed(collapsed)
        setComputerOpen(!collapsed)
      }}
      sidebar={sidebar}
      chat={chat}
      computer={computer}
    />
  )
}
