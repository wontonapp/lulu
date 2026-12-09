import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { BookmarkPlus, Brain, BrainRow, CalendarClock, Eye, Folders, Gift, Hand, Menu, MoreHorizontal, PanelLeftOpen, PanelRightClose, PanelRightOpen, Play, Trash } from '@/components/icons'
import { Switch } from '@/components/ui/switch'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import type { PanelImperativeHandle } from 'react-resizable-panels'
import { toast } from 'sonner'

import { Mark } from '@/components/brand'
import { DesktopLayout } from '@/components/desktop-layout'
import { ErrorState } from '@/components/error-state'
import { Retryable } from '@/lib/retryable'
import { StatusLabel } from '@/components/status'
import { BackButton, BAR_BUTTON, BAR_PILL, BAR_SUBTITLE, BAR_TITLE, FloatingBar } from '@/components/page-header'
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
import { chatHint, chatPhase } from '@/features/chat/composer-actions'
import { PinnedPlan } from '@/features/chat/pinned-plan'
import { Thread } from '@/features/chat/thread'
import { rememberRead, scheduleRead, takeRead } from '@/features/chat/deferred-read'
import { ProjectIcon } from '@/features/projects/project-icon'
import { TaskContext, type Surface, type TaskContextValue } from '@/features/chat/task-context'
import { followedSurface, type Followed } from '@/features/computer/follow'
import { ShareDialog } from '@/features/share/share-dialog'
import { useBackgroundTaskToasts } from '@/features/tasks/finish-toasts'
import { AgentRail } from '@/features/agents/agent-rail'
import { clearSideChat, startSideChat } from '@/features/agents/open-side'
import { useAgent, useAgentActivity, useAgentChats, overviewKey } from '@/features/agents/data'
import { agentStateFrom, sideChatName, type AgentState } from '@/features/agents/model'
import { AgentStage } from '@/features/agents/avatar'
import { usePetPlayback } from '@/features/agents/pet-playback'
import { usePets } from '@/features/pets/data'
import { usePetTap } from '@/features/pets/sound'
import { SaveTemplateDialog } from '@/features/templates/save-template-dialog'
import { TemplateCards } from '@/features/templates/template-cards'
import { useUseTemplate } from '@/features/templates/data'
import { ScheduleDialog } from '@/features/scheduled/schedule-dialog'
import { useProfile } from '@/features/settings/data'
import { followUpProvider } from '@/features/suggest/composer/followup-provider'
import { historyProvider } from '@/features/suggest/composer/history-provider'
import { rememberHistory } from '@/features/suggest/composer/history-store'
import { FollowUpChips } from '@/features/suggest/followup/followup-chips'
import { useFollowUps } from '@/features/suggest/followup/store'
import { trackSuggestion } from '@/features/suggest/telemetry'
import type { SuggestContext } from '@/features/suggest/types'
import { WorkspaceDeleteDialog } from './workspace-delete-dialog'
import { WorkspaceMobile } from './workspace-mobile'
import {
  tasksKey,
  uploadToTask,
  useDeleteTask,
  useProjects,
  useTaskAction,
  useConfirmRead,
  useTasks,
  useUnreadAnchor,
  useWarmTask,
} from '@/features/tasks/queries'
import { useIsMobile } from '@/hooks/use-media'
import { useTyping } from '@/hooks/use-typing'
import { useNow } from '@/hooks/use-now'
import { useTaskStream } from '@/hooks/use-task-stream'
import { startDirect } from '@/lib/direct'
import { api, isApiError } from '@/lib/api'
import { setComputerOpen, useComputerOpen } from '@/lib/computer-pref'
import { useShowToolDetails } from '@/lib/display-prefs'
import { useCacheVerified, useRestoringGate, persister } from '@/lib/query-cache'
import { describeError } from '@/lib/errors'
import { newClientId, type SendResult } from '@/lib/pending-send'
import { chatBody } from '@/lib/send-message'
import { formatDuration } from '@/lib/format'
import { MAX_PICKS, pickLabel, picksBlock, type PreviewPick } from '@/lib/pick'
import { stoppedSteps } from '@/lib/stopped'
import { foldEvents } from '@/lib/task-view'
import { toStoredMessages, toThreadMessages } from '@/lib/thread-messages'
import { uploadMissing } from '@/lib/upload'
import { taskTitle, type TaskDetail, type TaskStatus, type Template } from '@/lib/types'
import { cn } from '@/lib/utils'

import { StatusBanner } from './status-banner'

const loadComputerPanel = () => import('@/features/computer/computer-panel').then((m) => ({ default: m.ComputerPanel }))

type MobileTab = 'tasks' | 'chat' | 'computer' | 'pets'

const SURFACE_HINT: Record<Surface, string> = { terminal: '运行记录', browser: '浏览器', files: '文件', preview: '预览' }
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
  const restoring = useRestoringGate()
  const verified = useCacheVerified()
  const blocked = restoring || !verified
  // One paged source for the row and the messages; a side chat waits for its
  // read mark so peeking does not move it.
  const detail = useInfiniteQuery({
    queryKey: ['task-messages', liveId],
    enabled: !!liveId && !blocked,
    initialPageParam: 0,
    getNextPageParam: (last: TaskDetail) => (last.messages && last.messages.length >= 100 ? last.messages[0]?.seq : undefined),
    queryFn: ({ pageParam }) =>
      api<TaskDetail>(`/api/tasks/${encodeURIComponent(liveId!)}`, {
        query: pageParam === 0 ? {} : { before: String(pageParam), limit: '100' },
      }),
  })
  const page = detail.data?.pages[0]
  useWarmTask(liveId, !blocked)
  // Status queries are the truth after a reconnect, a wake-up, or a watchdog;
  // the stream only fills in the detail.
  const syncStatus = useCallback(() => {
    if (!liveId) return
    void client.invalidateQueries({ queryKey: ['task', liveId] })
    void client.invalidateQueries({ queryKey: ['task-messages', liveId] })
    void client.invalidateQueries({ queryKey: tasksKey })
    void client.invalidateQueries({ queryKey: overviewKey })
  }, [client, liveId])
  const stream = useTaskStream(liveId, { onSync: syncStatus, from: page?.liveFrom ?? null })
  useEffect(() => {
    if (liveId) clearSideChat(liveId)
  }, [liveId])
  const action = useTaskAction()
  const deleteTask = useDeleteTask()
  const useTemplate = useUseTemplate()
  const agent = useAgent(verified)
  const chats = useAgentChats(verified)
  const pets = usePets(verified)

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
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false)
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const leftRef = useRef<PanelImperativeHandle | null>(null)
  const rightRef = useRef<PanelImperativeHandle | null>(null)

  useEffect(() => {
    if (verified) void startDirect()
  }, [verified])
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
  const toggleMemory = (off: boolean): void => {
    if (taskId === null || creating) return
    void api(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'PATCH', body: { memoryOff: off } })
      .then(async () => {
        await Promise.all([
          client.invalidateQueries({ queryKey: ['task-messages', taskId] }),
          client.invalidateQueries({ queryKey: ['task', taskId] }),
          client.invalidateQueries({ queryKey: ['tasks'] }),
        ])
      })
      .catch((failure: unknown) => toast.error(describeError(failure).title, { description: describeError(failure).hint }))
  }
  const anchor = useUnreadAnchor(`${sideRoute ? 'side' : 'task'}:${liveId}`, page, detail.dataUpdatedAt)
  const confirm = useConfirmRead(liveId, [['task-messages', liveId], tasksKey, overviewKey], verified)
  // On a wide screen the open rail shows the row beside the chat; leave its
  // badge alone until the rail is collapsed or the reader leaves the chat.
  const folded = isMobile || leftCollapsed
  const sendRead = useCallback((id: string, seq: number) => {
    if (!persister.verified()) {
      rememberRead(id, seq)
      scheduleRead(id, 500, (value) => sendRef.current(id, value))
      return
    }
    void api(`/api/tasks/${encodeURIComponent(id)}/read`, { method: 'POST', body: { seq } })
      .then(() => {
        void client.invalidateQueries({ queryKey: tasksKey })
        void client.invalidateQueries({ queryKey: overviewKey })
      })
      .catch(() => undefined)
  }, [client])
  const sendRef = useRef(sendRead)
  sendRef.current = sendRead
  const confirmSeen = useCallback((seq: number) => {
    if (!liveId) return
    if (folded && persister.verified()) confirm(seq)
    else rememberRead(liveId, seq)
  }, [confirm, folded, liveId])
  // The rail stays open beside the chat, so leaving a row would otherwise clear
  // its unread badge in the very list the reader is looking at. Hold the newest
  // line seen and let a quick return cancel the send.
  useEffect(() => {
    const id = liveId
    if (!id) return
    const kept = takeRead(id)
    if (kept !== undefined) rememberRead(id, kept)
    return () => {
      const seq = takeRead(id)
      if (seq === undefined) return
      rememberRead(id, seq)
      scheduleRead(id, 1_000, (value) => sendRef.current(id, value))
    }
  }, [liveId])
  useEffect(() => {
    if (!liveId) return
    const seq = takeRead(liveId)
    if (seq === undefined) return
    if (folded && verified) confirm(seq)
    else rememberRead(liveId, seq)
  }, [confirm, folded, liveId, verified])
  // The unread jump pages back until the first unread message is loaded; the
  // page data in the closure is stale after every fetch, so track the result.
  const loadUnread = useCallback(async () => {
    const wanted = anchor.firstUnreadId
    if (!wanted) return
    const found = (pages: TaskDetail[]): boolean => pages.some((entry) => (entry.messages ?? []).some((message) => message.id === wanted))
    let pages = detail.data?.pages ?? []
    let more = detail.hasNextPage
    for (let attempt = 0; attempt < 200 && !found(pages) && more; attempt += 1) {
      const next = await detail.fetchNextPage()
      if (next.isError) throw next.error
      pages = next.data?.pages ?? pages
      more = next.hasNextPage
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    if (!found(pages)) throw new Error('未读消息没加载出来')
  }, [anchor.firstUnreadId, detail])
  const serverTask = page?.task ?? task
  // A fresh side chat starts as a finished task row with no events; claiming
  // "已完成" before anything ran reads wrong.
  const hasRun = view.lastSeq > 0 || serverTask?.status !== 'done' || (page?.liveFrom ?? 0) > 0 || (page?.messages?.length ?? 0) > 0
  // The row is the truth; events only win while they are newer than it. A
  // round that ended while the stream was away leaves the fold on "running"
  // with no terminal event of its own.
  const serverAt = serverTask?.updatedAt ? Date.parse(serverTask.updatedAt) : 0
  const eventAt = view.lastTs ? Date.parse(view.lastTs) : 0
  // A side chat is created as a finished row before anything ran; only the row
  // finishing for real, a message or an event makes the label true.
  const fresh = serverTask?.status === 'done' && !serverTask.finishedAt && view.lastSeq === 0 && (page?.liveFrom ?? 0) === 0 && (page?.messages?.length ?? 0) === 0
  const status: TaskStatus | null = fresh ? null : view.status && eventAt > serverAt ? view.status : ((serverTask?.status ?? null) as TaskStatus | null)
  const errorCategory = view.failure?.category ?? (typeof serverTask?.error === 'object' ? serverTask.error?.category ?? null : null)
  const shownView = useMemo(() => {
    if (view.failure || status !== 'failed' || typeof serverTask?.error !== 'object' || !serverTask.error?.message) return view
    const failure = {
      message: serverTask.error.message,
      category: serverTask.error.category,
      ...(serverTask.error.message.match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/)?.[0] ? { resetsAt: serverTask.error.message.match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/)![0] } : {}),
    }
    return { ...view, failure, turns: [...view.turns, { id: 'stored-failure', ts: new Date().toISOString(), user: null, parts: [{ kind: 'error' as const, ...failure }] }] }
  }, [view, status, serverTask])
  const liveTask = status === 'running' || status === 'queued' || status === 'waiting_user'
  // Waiting for an answer is not work: no stop, and the box asks for the answer instead.
  const working = status === 'running' || status === 'queued'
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
  // Rounds before `liveFrom` are not replayed; their messages come from the
  // table, newest page first and older pages as the reader scrolls up.
  const stored = useMemo(() => {
    const seen = new Set<string>()
    const rows = [...(detail.data?.pages ?? [])].reverse().flatMap((entry) => [
      ...(entry.messages ?? []).map((message) => ({ ...message, attachments: message.attachments ?? [], reactions: message.reactions ?? [] })),
      ...(entry.bubbles ?? []).map((bubble) => ({ id: bubble.id, role: 'assistant' as const, text: bubble.text ?? '', attachments: [], reactions: [], createdAt: bubble.createdAt, seq: 0, roundId: bubble.roundId, channel: bubble.channel, ...(bubble.delivery ? { delivery: bubble.delivery } : {}), ...(bubble.deliverable ? { deliverable: bubble.deliverable } : {}) })),
    ]).filter((row) => { if (seen.has(row.id)) return false; seen.add(row.id); return true }).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    return rows
  }, [detail.data])
  const storedSeqs = useMemo(() => new Map(stored.map((row) => [row.id, row.seq])), [stored])
  const messages = useMemo(
    () => [...toStoredMessages(stored, view), ...toThreadMessages(shownView, thinking, showDetails, storedSeqs)],
    [stored, storedSeqs, shownView, thinking, showDetails],
  )
  const loadOlder = (): void => {
    if (detail.hasNextPage && !detail.isFetchingNextPage) void detail.fetchNextPage()
  }
  const now = useNow(status === 'running', 1000)
  // The header uses the same name the sidebar shows, number included.
  const sideChat = (chats.data ?? []).find((chat) => chat.id === taskId)
  const title = creating
    ? '新临时会话'
    : sideRoute
    ? (task?.title || sideChatName(sideChat, chats.data ?? []))
    : task
      ? taskTitle(task)
      : view.prompt
        ? taskTitle({ prompt: view.prompt, title: null })
        : ''
  const lastStep = activityData?.steps.at(-1)
  const liveStep = lastStep?.title ?? null
  const activePet = pets.data?.find((one) => one.id === agent.data?.activePetId) ?? null
  const petTap = usePetTap(activePet?.clips ?? [])
  const playback = usePetPlayback(view.clip, activePet?.clips ?? [], activePet?.unlocked ?? [])
  // The pets list is a second query; the overview row still names the pet
  // when that list is slow or broken, and either portrait beats an empty ring.
  const petPortrait = activePet?.portraitSmall ?? activePet?.portrait ?? agent.data?.pet?.portraitSmall ?? agent.data?.pet?.portrait ?? null
  const petFallback = activePet?.portraitFallback ?? agent.data?.pet?.portraitFallback ?? null
  const petTransparent = activePet?.transparentPortrait ?? agent.data?.pet?.transparentPortrait
  const petName = activePet?.name ?? agent.data?.pet?.name ?? '噜噜'
  const pet = agent.data?.pet ? { name: agent.data.pet.name, portrait: agent.data.pet.portraitSmall ?? agent.data.pet.portrait ?? null, portraitFallback: petFallback, transparentPortrait: petTransparent } : null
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
          toast(`最多一次选 ${MAX_PICKS} 处`, { description: '先删掉一个再选' })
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
    async (text: string, files: File[], clientId = newClientId(), typingNow?: boolean) => {
      let sent = false
      const withPicks = picks.length > 0 ? `${text || '改一下选中的地方'}\n\n${picksBlock(picks)}` : text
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
        const result = (await action.mutateAsync({ taskId: targetId, action: 'messages', body: chatBody(withPicks, clientId, typingNow ?? typing.recent(), attachments) })) as SendResult
        sent = true
        return result
      } catch (failure) {
        throw failure
      } finally {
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

  const canShare = !!liveId && (page?.canEdit ?? (!projects.isPending && (task?.owner === me.data?.username || projectRole !== 'read')))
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
      retryDelivery: async (roundId: string) => {
        if (!liveId) return
        try {
          await api(`/api/tasks/${encodeURIComponent(liveId)}/rounds/${encodeURIComponent(roundId)}/retry`, { method: 'POST', body: {} })
          await detail.refetch()
        } catch (failure) {
          const copy = describeError(failure)
          toast.error(copy.title, { description: copy.hint })
        }
      },
      openSurface,
      answer: async (text: string) => {
        if (!liveId) return
        await action.mutateAsync({ taskId: liveId, action: 'messages', body: { text } })
      },
      install: async (item: { source: string; ref: string }, proposalId: string): Promise<string> => {
        if (!liveId) throw new Error('还没有对话')
        const result = await api<{ text: string }>(`/api/connectors/catalog/proposals/${encodeURIComponent(proposalId)}/confirm`, {
          method: 'POST',
          body: { source: item.source, ref: item.ref, taskId: liveId },
        })
        return result.text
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
        const pageId = view.preview?.pageId
        if (!pageId) return false
        try {
          const minted = await api<{ url: string }>(`/api/pages/${encodeURIComponent(pageId)}/preview`, { method: 'POST', body: { file: view.preview?.path } })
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
  const placeholder = chatHint(chatPhase({ working, asking: status === 'waiting_user', fresh: sideIdle }), `让${pet?.name ?? '它'}另外做件事`)

  const profile = useProfile()
  const followUps = useFollowUps(stream.events, page?.followUps)
  const lastUserText = view.turns.at(-1)?.user?.text
  useEffect(() => {
    if (!followUps || profile.data?.profile?.suggestFollowups !== true) return
    trackSuggestion('followup', 'shown', isMobile ? 'mobile' : 'desktop')
  }, [followUps?.roundId, profile.data?.profile?.suggestFollowups, isMobile])
  const suggestContext = useMemo(
    (): Omit<SuggestContext, 'text' | 'cursor' | 'isMobile'> => ({
      chatId: liveId,
      chatKind: sideRoute ? 'side' : task?.kind === 'task' ? 'task' : 'main',
      projectId: task?.projectId ?? null,
      ...(lastUserText ? { lastUserMessage: lastUserText } : {}),
    }),
    [liveId, sideRoute, task?.kind, task?.projectId, lastUserText],
  )
  const suggestHistory = profile.data?.profile?.suggestHistory !== false
  const suggestionProviders = useMemo(() => {
    const list = []
    if (profile.data?.profile?.suggestFollowups === true && followUps) list.push(followUpProvider(() => followUps.items))
    if (suggestHistory && me.data?.id) list.push(historyProvider(me.data.id))
    return list
  }, [followUps, me.data?.id, profile.data?.profile?.suggestFollowups, suggestHistory])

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
          recommend={asking.recommend}
          mobile={isMobile}
          onAnswer={context.answer}
          onInstall={context.install}
        />
      )}
    </>
  )

  const streamError =
    liveId && stream.state === 'failed' && stream.error && ['not_found', 'forbidden'].includes(stream.error.code) ? stream.error : null

  const chat = (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <FloatingBar>
        <BackButton />
        {!isMobile && leftCollapsed && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" className={BAR_BUTTON} onClick={() => leftRef.current?.expand()} aria-label="展开侧栏">
                <PanelLeftOpen />
              </button>
            </TooltipTrigger>
            <TooltipContent>展开侧栏</TooltipContent>
          </Tooltip>
        )}
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {(activePet || agent.data?.pet) && (
            <AgentStage
              clip={petTap.clip ?? playback.clip}
              mode={petTap.clip ? 'once' : playback.mode}
              motion={playback.motion}
              portrait={petPortrait}
              fallback={petFallback}
              transparent={petTransparent}
              name={petName}
              compact
              onTap={petTap.tap}
              token={petTap.clip ? petTap.token : playback.token}
              now={petTap.clip !== null}
              onClipEnd={() => { if (petTap.clip) petTap.end(); else playback.ended() }}
              className="size-9 rounded-full"
            />
          )}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1">
              <h1 className={BAR_TITLE}>{taskId ? title || '…' : '新对话'}</h1>
              {taskId && serverTask?.memoryOff === true && (
                <Button variant="ghost" size="icon" className="tap relative size-6 shrink-0" onClick={() => toggleMemory(false)} aria-label="记忆已关，点一下恢复记忆">
                  <Brain className="size-4" />
                </Button>
              )}
            </span>
            {liveStep && <span className={BAR_SUBTITLE}>{liveStep}</span>}
          </span>
          {taskId && <StatusLabel status={status} errorCategory={errorCategory} className="hidden shrink-0 sm:inline-flex" />}
          {taskId && view.takeover.active && (
            <span className="flex shrink-0 items-center gap-1 text-[11px] text-info">
              <Hand className="size-3" /> 你在操作浏览器
            </span>
          )}
          {taskId && !sideRoute && hasRun && elapsed !== null && elapsed > 0 && (
            <span className="hidden shrink-0 font-mono text-[11px] text-muted-foreground sm:inline">{formatDuration(elapsed)}</span>
          )}
          {taskId && stream.state === 'updating' && (
            <span className="flex shrink-0 items-center gap-1 text-[11px] text-info">
              <Spinner className="size-3" /> 更新中
            </span>
          )}
        </div>
        {hint && (isMobile || rightCollapsed) && (
          <Button
            variant="outline"
            size="sm"
            className={cn(BAR_PILL, 'max-w-44 shrink-0 gap-1.5 text-xs font-normal')}
            onClick={() => openSurface(hint.surface, hint.path ?? undefined)}
          >
            <Eye className="size-3.5" />
            <span className="truncate">{liveTask ? `正在用${SURFACE_HINT[hint.surface]} · 查看` : `查看${SURFACE_HINT[hint.surface]}`}</span>
          </Button>
        )}
        {isMobile && (
          <button
            type="button"
            className={BAR_BUTTON}
            onClick={() => {
              setComputerMounted(true)
              setMobileTab('computer')
            }}
            aria-label="电脑"
          >
            <Folders />
          </button>
        )}
        {canShare && liveId && (
          <div className="hidden sm:block">
            <ShareDialog key={liveId} taskId={liveId} owner={task?.owner === me.data?.username} />
          </div>
        )}
        {taskId && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className={BAR_BUTTON} aria-label="更多">
                <MoreHorizontal />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {(status === 'failed' || status === 'interrupted' || status === 'cancelled') && (
                <DropdownMenuItem onSelect={() => void resume()}>
                  <Play /> 继续
                </DropdownMenuItem>
              )}
              {serverTask?.mine === true && serverTask.projectId == null && serverTask.kind !== 'cobuild' && (
                <DropdownMenuItem
                  onSelect={(event) => {
                    event.preventDefault()
                    toggleMemory(serverTask.memoryOff !== true)
                  }}
                >
                  <BrainRow /> 不用记忆
                  <Switch className="pointer-events-none ml-auto" size="sm" checked={serverTask.memoryOff === true} aria-hidden tabIndex={-1} />
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setScheduleOpen(true)}>
                <CalendarClock /> 设为定时
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSaveTemplateOpen(true)}>
                <BookmarkPlus /> 存为模板
              </DropdownMenuItem>
              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteOpen(true)}>
                <Trash /> {sideRoute ? '删除临时会话' : '删除这段对话'}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!isMobile && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className={BAR_BUTTON}
                onClick={() => {
                  const next = !computerOpen
                  setComputerOpen(next)
                  if (next) setHint(null)
                }}
                aria-label={computerOpen ? '收起电脑面板' : '展开电脑面板'}
              >
                {computerOpen ? <PanelRightClose /> : <PanelRightOpen />}
              </button>
            </TooltipTrigger>
            <TooltipContent>{computerOpen ? '收起噜噜的电脑' : '展开噜噜的电脑'}</TooltipContent>
          </Tooltip>
        )}
      </FloatingBar>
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
              navigate('/', { replace: true })
            },
            onError: (error) => toast.error(describeError(error).title, { description: describeError(error).hint }),
          })
        }}
      />
      <div className="min-h-0 flex-1">
        {streamError ? (
          <ErrorState error={streamError} onRetry={() => navigate('/')} className="pt-[calc(var(--top,var(--bar))+2.5rem)]" />
        ) : liveId && !verified && messages.length === 0 ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner /> 正在载入任务…
          </div>
        ) : liveId && stream.state === 'loading' && messages.length === 0 && detail.isPending ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner /> 正在载入…
          </div>
        ) : (
          <TaskContext.Provider value={context}>
            <Thread
              key={sideRoute ? 'side' : (taskId ?? 'new')}
              scene={sideRoute ? 'side_chat' : 'main_chat'}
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
              unread={anchor.unread}
              firstUnreadId={anchor.firstUnreadId}
              firstUnreadSeq={anchor.firstUnreadSeq ?? page?.firstUnreadSeq ?? null}
              ready={!!page}
              onLoadUnread={loadUnread}
              onSeen={confirmSeen}
              {...(cursor === null && detail.hasNextPage ? { onOlder: loadOlder } : {})}
              fetchingOlder={detail.isFetchingNextPage}
              banner={banner}
              suggestContext={suggestContext}
              suggestionProviders={suggestionProviders}
              onMessageSubmitted={(text) => {
                if (!suggestHistory || !me.data?.id) return
                void rememberHistory(me.data.id, {
                  text,
                  chatKind: suggestContext.chatKind,
                  chatId: liveId,
                  projectId: suggestContext.projectId,
                  ...(lastUserText ? { prevText: lastUserText } : {}),
                })
              }}
              renderLastAssistantFooter={(message) => {
                if (profile.data?.profile?.suggestFollowups !== true || !followUps) return null
                const roundId = (message.metadata as { custom?: { roundId?: unknown } } | undefined)?.custom?.roundId
                if (typeof roundId !== 'string' || roundId !== followUps.roundId) return null
                return (
                  <FollowUpChips
                    items={followUps.items}
                    onPick={(prompt) => {
                      trackSuggestion('followup', 'accepted', isMobile ? 'mobile' : 'desktop')
                      setDraft({ text: prompt, seq: Date.now() })
                    }}
                  />
                )
              }}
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
                    lowerEmpty: true,
                    empty: (
                      <div className="flex justify-center pb-2">
                        <AgentStage clip={null} portrait={petPortrait} fallback={petFallback} transparent={petTransparent} name={petName} className="size-16 rounded-full" />
                      </div>
                    ),
                  }
                : {})}
              draft={draft}
              {...(!sideRoute
                ? {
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
