import { Clock, ListTodo, MessageSquarePlus, PanelLeftClose, Plus, Search, UserRound, Users } from '@/components/icons'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useRef } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import { Wordmark } from '@/components/brand'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { NotificationBell } from '@/features/notifications/notification-bell'
import { useAgentRest } from './data'
import { useContacts, useDms } from '@/features/friends/data'
import { cn } from '@/lib/utils'
import { GroupRows } from '@/features/groups/group-list'

import { AgentAvatar } from './avatar'
import { agentStateOf, isBusy, sideChatName, stateWord, type AgentProfile, type AgentState, type SideChat } from './model'
import type { WireChat } from './data'

const STATUS: Record<string, string> = {
  queued: '排队',
  running: '在跑',
  waiting_user: '等你',
  interrupted: '中断',
  done: '完成',
  failed: '失败',
  cancelled: '停了',
}
const FIRST = ['running', 'waiting_user', 'queued']

function TaskRow({ task, active, onPick }: { task: WireChat; active: boolean; onPick?: () => void }) {
  return (
    <Link
      to={`/t/${task.id}`}
      onClick={onPick}
      className={cn(
        'relative flex items-center gap-2 rounded-md py-1.5 pr-2 pl-2.5 text-[13px] hover:bg-sidebar-accent',
        active && 'bg-sidebar-accent before:absolute before:top-1/2 before:left-0 before:h-4 before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-foreground',
      )}
    >
      {task.status === 'running' ? (
        <span className="grid size-3.5 shrink-0 place-items-center" aria-hidden>
          <span className="size-1.5 animate-breathe rounded-full bg-seal" />
        </span>
      ) : (
        <ListTodo className="size-3.5 shrink-0 text-sidebar-muted" />
      )}
      <span className={cn('min-w-0 flex-1 truncate', task.unread && 'font-medium')}>{task.title || '任务'}</span>
      <span className={cn('shrink-0 text-[11px]', task.status === 'failed' ? 'text-destructive' : task.status === 'waiting_user' ? 'text-warn' : task.status === 'running' ? 'text-seal' : 'text-sidebar-muted')}>
        {STATUS[task.status] ?? ''}
      </span>
      {task.unread && <span className="size-1.5 shrink-0 rounded-full bg-unread" aria-label="未读" />}
    </Link>
  )
}


type ChatRowItem =
  | { kind: 'side'; chat: SideChat }
  | { kind: 'tasks-header'; working: number }
  | { kind: 'task'; task: WireChat }
  | { kind: 'empty'; text: string }
  | { kind: 'skeleton' }

/**
 * Side chats and task cards share one scroll box; with a hundred-plus rows only
 * the visible slice is mounted. Ordering and headers are unchanged.
 */
function VirtualChats({
  chats,
  tasks,
  tasksPending,
  activeSideId,
  activeTaskId,
  onPick,
}: {
  chats: SideChat[]
  tasks: WireChat[]
  tasksPending?: boolean
  activeSideId?: string | null
  activeTaskId?: string | null
  onPick?: () => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const working = tasks.filter((task) => FIRST.includes(task.status)).length
  const items: ChatRowItem[] = [
    ...(chats.length === 0 ? [{ kind: 'empty' as const, text: '还没有旁聊' }] : chats.map((chat) => ({ kind: 'side' as const, chat }))),
    { kind: 'tasks-header', working },
    ...(tasksPending ? [{ kind: 'skeleton' as const }] : tasks.length === 0 ? [{ kind: 'empty' as const, text: '还没有任务卡' }] : tasks.map((task) => ({ kind: 'task' as const, task }))),
  ]
  const virtual = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (items[index]?.kind === 'tasks-header' ? 44 : 30),
    overscan: 10,
  })

  const render = (item: ChatRowItem) => {
    if (item.kind === 'empty') return <p className="px-2.5 py-1 text-xs text-sidebar-muted">{item.text}</p>
    if (item.kind === 'skeleton') return <Skeleton className="mx-1 h-8 w-[calc(100%-0.5rem)]" />
    if (item.kind === 'tasks-header') {
      return (
        <div className="flex items-center gap-2 px-1.5 pt-4">
          <p className="flex-1 text-[11px] font-medium tracking-wide text-sidebar-muted uppercase">任务卡</p>
          {item.working > 0 && (
            <Link to="/" className="text-[11px] text-primary hover:underline">
              后台 {item.working} 件
            </Link>
          )}
        </div>
      )
    }
    if (item.kind === 'task') return <TaskRow task={item.task} active={item.task.id === activeTaskId} onPick={onPick} />
    const { chat } = item
    return (
      <Link
        to={`/side/${chat.id}`}
        onClick={onPick}
        className={cn(
          'relative flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] hover:bg-sidebar-accent',
          chat.id === activeSideId && 'bg-sidebar-accent before:absolute before:top-1/2 before:left-0 before:h-4 before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-foreground',
        )}
      >
        <span className="min-w-0 flex-1 truncate">{sideChatName(chat, chats)}</span>
      </Link>
    )
  }

  return (
    <div ref={scrollRef} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-1.5 py-1">
      <div className="relative" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((row) => (
          <div key={row.key} className="absolute inset-x-0 top-0" style={{ transform: `translateY(${row.start}px)` }}>
            {render(items[row.index]!)}
          </div>
        ))}
      </div>
    </div>
  )
}


/** One agent: its main talk, side chats, and the tasks it sent out. */
export function AgentSidebar({
  agent,
  pending,
  active,
  sideChats,
  activeSideId,
  activeTaskId,
  tasks,
  tasksPending,
  state,
  busy,
  waiting,
  onNewSideChat,
  onCollapse,
  onPick,
}: {
  agent: AgentProfile | undefined
  pending?: boolean
  active: 'main' | 'task' | 'other'
  sideChats: SideChat[]
  activeSideId?: string | null
  activeTaskId?: string | null
  tasks: WireChat[]
  tasksPending?: boolean
  /** Live state from the open task stream; beats the 15 s overview poll. */
  state?: AgentState
  busy?: boolean
  waiting?: boolean
  onNewSideChat?: () => void
  onCollapse?: () => void
  onPick?: () => void
}) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  // The longest prefix wins, so /pets/activities lights 活动 and not 噜噜.
  useAgentRest()
  const rows = tasks
    .slice()
    .sort((a, b) => Number(FIRST.includes(b.status)) - Number(FIRST.includes(a.status)))

  const contacts = useContacts()
  const dms = useDms()
  const agentState = state ?? agentStateOf({
    busy,
    waiting,
    taskStatuses: rows.map((task) => task.status),
    sideStatuses: sideChats.map((chat) => chat.status),
    fallback: agent?.state ?? 'unknown',
  })
  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-12 shrink-0 items-center justify-between px-3">
        <button type="button" onClick={() => navigate('/')} className="rounded focus-visible:outline-2">
          <Wordmark live />
        </button>
        <div className="flex items-center gap-1">
          <NotificationBell />
          {onCollapse && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" className="size-7 text-sidebar-muted" onClick={onCollapse} aria-label="收起侧栏">
                  <PanelLeftClose />
                </Button>
              </TooltipTrigger>
              <TooltipContent>收起侧栏</TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>

      <div className="px-3 pt-1 text-[11px] font-medium tracking-wide text-sidebar-muted uppercase">我的噜噜</div>
      <div className="px-1.5">
        {pending && <Skeleton className="h-14 w-full" />}
        {agent && (
          <Link
            to="/"
            onClick={onPick}
            className={cn(
              'relative flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-sidebar-accent',
              active === 'main' && 'bg-sidebar-accent before:absolute before:top-1/2 before:left-0 before:h-4 before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-foreground',
            )}
          >
            <AgentAvatar src={agent.portraitSmall ?? agent.portrait} name={agent.name} className="size-9" busy={agentState !== 'waiting' && isBusy(agentState)} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{agent.name}</span>
              <span className={cn('flex items-center gap-1 text-[11px] text-sidebar-muted', agentState !== 'waiting' && isBusy(agentState) && 'text-seal')}>
                {agentState === 'waiting' && <Clock className="size-3 shrink-0" />}
                {stateWord(agentState)}
              </span>
            </span>
            {agent.unread > 0 && <span className="size-1.5 shrink-0 rounded-full bg-unread" aria-label="未读" />}
          </Link>
        )}
      </div>

      <div className="mt-3 flex shrink-0 items-center gap-1 px-3">
        <p className="text-[11px] font-medium tracking-wide text-sidebar-muted uppercase">通讯录</p>
        <Link to="/contacts" onClick={onPick} className={cn('relative ml-auto grid size-6 place-items-center rounded hover:bg-sidebar-accent', pathname === '/contacts' ? 'bg-sidebar-accent text-foreground' : 'text-sidebar-muted')} aria-label="找同事">
          <Search className="size-3.5" />
          {(contacts.data?.requests.length ?? 0) > 0 && (
            <span className="absolute -top-0.5 -right-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-unread px-0.5 text-[9px] text-white">
              {contacts.data!.requests.length}
            </span>
          )}
        </Link>
      </div>
      <div className="px-1.5">
        {(dms.data?.dms ?? []).slice(0, 5).map((thread) => (
          <Link
            key={thread.id}
            to={`/dm/${thread.taskId}`}
            onClick={onPick}
            className={cn(
              'relative flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-accent',
              pathname === `/dm/${thread.taskId}` && 'bg-sidebar-accent font-medium before:absolute before:top-1/2 before:left-0 before:h-4 before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-foreground',
            )}
          >
            <AgentAvatar src={thread.peer.image} name={thread.peer.name} className="size-6" />
            <span className="min-w-0 flex-1 truncate">{thread.peer.name}</span>
            {thread.typing && <span className="text-[10px] text-sidebar-muted">输入中</span>}
            {thread.unread > 0 && <span className="grid h-4 min-w-4 place-items-center rounded-full bg-unread px-1 text-[10px] text-white">{thread.unread}</span>}
          </Link>
        ))}
        {(dms.data?.dms.length ?? 0) === 0 && (
          <Link to="/contacts" onClick={onPick} className="flex items-center gap-2 px-2.5 py-1 text-xs text-sidebar-muted hover:text-foreground">
            <Users className="size-3.5" /> 加同事，开始私聊
          </Link>
        )}

      <div className="mt-4 flex shrink-0 items-center gap-1 px-3">
        <p className="text-[11px] font-medium tracking-wide text-sidebar-muted uppercase">群聊</p>
        <Link to="/contacts?new=group" onClick={onPick} className="ml-auto grid size-6 place-items-center rounded text-sidebar-muted hover:bg-sidebar-accent" aria-label="建群">
          <Plus className="size-3.5" />
        </Link>
      </div>
      <div className="px-1.5">
        <GroupRows onPick={onPick} limit={5} />
      </div>
      </div>

      <div className="mt-4 flex shrink-0 items-center gap-1 px-3">
        <p className="text-[11px] font-medium tracking-wide text-sidebar-muted uppercase">旁聊</p>
        {onNewSideChat && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="ml-auto size-6 text-sidebar-muted" data-track="side.new" onClick={onNewSideChat} aria-label="新建旁聊">
                <MessageSquarePlus className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>新建旁聊</TooltipContent>
          </Tooltip>
        )}
      </div>
      <VirtualChats
        chats={sideChats}
        tasks={rows}
        tasksPending={tasksPending}
        activeSideId={activeSideId}
        activeTaskId={activeTaskId}
        onPick={onPick}
      />

      <div className="shrink-0 border-t border-sidebar-border p-1.5">
        <Link
          to="/me"
          onClick={onPick}
          aria-current={pathname === '/me' ? 'page' : undefined}
          className={cn(
            'flex h-10 items-center gap-2.5 rounded-md px-2 text-sm hover:bg-sidebar-accent',
            pathname === '/me' ? 'bg-sidebar-accent font-medium text-foreground' : 'text-sidebar-muted',
          )}
        >
          <UserRound className="size-[18px]" /> 我的
        </Link>
      </div>
    </div>
  )
}
