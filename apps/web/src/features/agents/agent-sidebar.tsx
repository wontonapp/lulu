import { Bell, Clock, PanelLeftClose, PinRow, Plus, Search, Users } from '@/components/icons'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useNotices } from '@/features/notifications/data'
import { displayName, useMe } from '@/features/auth/session'
import { initials } from '@/lib/initials'
import { useHold } from '@/hooks/use-hold'
import { useAgentRest } from './data'
import { useContacts, useDms } from '@/features/friends/data'
import { cn } from '@/lib/utils'
import { GroupRows } from '@/features/groups/group-list'

import { AgentAvatar } from './avatar'
import { agentStateOf, isBusy, stateWord, type AgentProfile, type AgentState, type SideChat } from './model'
import type { WireChat } from './data'
import { SideMenu } from './side-menu'
import { mergeTasks, sideOf, TASK_TONE, taskHref, TaskMark, taskStatus, type TaskItem } from './task-list'

/** A task in the rail; a side chat's menu shows on hover, on focus, on a right click and while open. */
function TaskRow({ item, active, onPick }: { item: TaskItem; active: boolean; onPick?: () => void }) {
  const [menu, setMenu] = useState(false)
  const side = item.kind === 'side'
  const hold = useHold(side ? () => setMenu(true) : undefined)
  const navigate = useNavigate()
  const { word, tone } = taskStatus(item)
  return (
    <div className="group relative">
      <Link
        to={taskHref(item)}
        className={cn(
          'relative flex items-center gap-2 rounded-md py-1.5 pr-2 pl-2.5 text-[13px] hover:bg-sidebar-accent',
          active && 'bg-sidebar-accent before:absolute before:top-1/2 before:left-0 before:h-4 before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-foreground',
          // With no word to hold the corner, the name would run under the menu button.
          side && !word && (menu ? 'pr-8' : 'group-hover:pr-8 group-has-[:focus-visible]:pr-8'),
        )}
        {...hold}
        onClick={(event) => {
          hold?.onClick(event)
          if (!event.defaultPrevented) onPick?.()
        }}
      >
        <TaskMark item={item} className="size-3.5 text-sidebar-muted" />
        {item.pinned && <PinRow aria-label="已置顶" className="-mr-1 size-3 shrink-0 text-sidebar-muted" />}
        <span className={cn('min-w-0 flex-1 truncate', item.unread && 'font-medium')}>{item.name}</span>
        {/* The menu button takes this corner while it shows. Keyboard focus only: a mouse click also focuses the link and must not blank the word. */}
        <span className={cn('flex shrink-0 items-center gap-2', side && 'group-hover:invisible group-has-[:focus-visible]:invisible', menu && 'invisible')}>
          {word && <span className={cn('text-[11px]', tone === 'muted' ? 'text-sidebar-muted' : TASK_TONE[tone])}>{word}</span>}
          {item.unread && <span className="size-1.5 rounded-full bg-unread" aria-label="未读" />}
        </span>
      </Link>
      {side && (
        <SideMenu
          chat={sideOf(item)}
          name={item.name}
          open={menu}
          onOpenChange={setMenu}
          onDeleted={() => { if (active) navigate('/', { replace: true }) }}
          className="absolute top-1/2 right-1 size-6 -translate-y-1/2 text-sidebar-muted opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 data-[state=open]:opacity-100"
        />
      )}
    </div>
  )
}

/** With a hundred-plus rows only the visible slice is mounted. */
function VirtualTasks({
  items,
  pending,
  activeSideId,
  activeTaskId,
  onPick,
}: {
  items: TaskItem[]
  pending?: boolean
  activeSideId?: string | null
  activeTaskId?: string | null
  onPick?: () => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const virtual = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 30,
    // By id, not by place: a row with its menu or delete question open must stay on its own chat when the list reorders.
    getItemKey: (index) => items[index]!.id,
    overscan: 10,
  })

  return (
    <div ref={scrollRef} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-1.5 py-1">
      {pending && items.length === 0 ? (
        <Skeleton className="mx-1 h-8 w-[calc(100%-0.5rem)]" />
      ) : items.length === 0 ? (
        <p className="px-2.5 py-1 text-xs text-sidebar-muted">还没有任务</p>
      ) : (
        <div className="relative" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map((row) => {
            const item = items[row.index]!
            return (
              <div key={row.key} className="absolute inset-x-0 top-0" style={{ transform: `translateY(${row.start}px)` }}>
                <TaskRow item={item} active={item.id === (item.kind === 'side' ? activeSideId : activeTaskId)} onPick={onPick} />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** One agent: its main talk and its tasks, the ones the owner opened and the ones it sent out alike. */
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
  const { pathname } = useLocation()
  const notices = useNotices()
  // The longest prefix wins, so /pets/activities lights 签到和活动 and not 噜噜.
  useAgentRest()
  const me = useMe()
  const who = displayName(me.data)
  const items = mergeTasks(sideChats, tasks)

  const contacts = useContacts()
  const dms = useDms()
  const agentState = state ?? agentStateOf({
    busy,
    waiting,
    taskStatuses: tasks.map((task) => task.status),
    sideStatuses: sideChats.map((chat) => chat.status),
    fallback: agent?.state ?? 'idle',
  })
  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-9 shrink-0 items-end px-3 pb-0.5">
        <Link to="/lulu" onClick={onPick} className="rounded text-[11px] font-medium tracking-wide text-sidebar-muted uppercase hover:text-sidebar-foreground">噜噜</Link>
        {onCollapse && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="ml-auto size-6 text-sidebar-muted" onClick={onCollapse} aria-label="收起侧栏">
                <PanelLeftClose className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>收起侧栏</TooltipContent>
          </Tooltip>
        )}
      </div>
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
            <AgentAvatar src={agent.portraitSmall ?? agent.portrait} fallback={agent.portraitFallback} transparent={agent.transparentPortrait} name={agent.name} className="size-9" busy={agentState !== 'waiting' && isBusy(agentState)} />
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
        <Link to="/contacts" onClick={onPick} className={cn('relative ml-auto grid size-6 place-items-center rounded hover:bg-sidebar-accent', pathname === '/contacts' ? 'bg-sidebar-accent text-foreground' : 'text-sidebar-muted')} aria-label="找人">
          <Search className="size-3.5" />
          {(contacts.data?.requests.length ?? 0) > 0 && (
            <span className="absolute -top-0.5 -right-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-unread px-0.5 text-[9px] text-unread-foreground">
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
            {thread.unread > 0 && <span className="grid h-4 min-w-4 place-items-center rounded-full bg-unread px-1 text-[10px] text-unread-foreground">{thread.unread}</span>}
          </Link>
        ))}
        {(dms.data?.dms.length ?? 0) === 0 && (
          <Link to="/contacts" onClick={onPick} className="flex items-center gap-2 px-2.5 py-1 text-xs text-sidebar-muted hover:text-foreground">
            <Users className="size-3.5" /> 加好友，开始私聊
          </Link>
        )}
      </div>

      <div className="mt-4 flex shrink-0 items-center gap-1 px-3">
        <p className="text-[11px] font-medium tracking-wide text-sidebar-muted uppercase">群聊</p>
        <Link to="/group/new" onClick={onPick} className="ml-auto grid size-6 place-items-center rounded text-sidebar-muted hover:bg-sidebar-accent" aria-label="建群">
          <Plus className="size-3.5" />
        </Link>
      </div>
      <div className="px-1.5">
        <GroupRows onPick={onPick} limit={5} />
      </div>

      <div className="mt-4 flex shrink-0 items-center gap-1 px-3">
        <p className="text-[11px] font-medium tracking-wide text-sidebar-muted uppercase">任务</p>
        {onNewSideChat && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" className="ml-auto grid size-6 place-items-center rounded text-sidebar-muted hover:bg-sidebar-accent" data-track="side.new" onClick={onNewSideChat} aria-label="新建任务">
                <Plus className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent>新建任务</TooltipContent>
          </Tooltip>
        )}
      </div>
      <VirtualTasks
        items={items}
        pending={tasksPending}
        activeSideId={activeSideId}
        activeTaskId={activeTaskId}
        onPick={onPick}
      />

      <div className="shrink-0 border-t border-sidebar-border p-1.5">
        <Link
          to="/notifications"
          onClick={onPick}
          aria-current={pathname === '/notifications' ? 'page' : undefined}
          className={cn(
            'flex h-10 items-center gap-2.5 rounded-md px-2 text-sm hover:bg-sidebar-accent',
            pathname === '/notifications' ? 'bg-sidebar-accent font-medium text-foreground' : 'text-sidebar-muted',
          )}
        >
          <Bell className="size-5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">通知</span>
          {notices.unread > 0 && <span className="grid h-4 min-w-4 place-items-center rounded-full bg-unread px-1 text-[10px] text-unread-foreground">{notices.unread > 99 ? '99+' : notices.unread}</span>}
        </Link>
        <Link
          to="/me"
          onClick={onPick}
          aria-current={pathname === '/me' ? 'page' : undefined}
          className={cn(
            'flex h-10 items-center gap-2.5 rounded-md px-2 text-sm hover:bg-sidebar-accent',
            pathname === '/me' ? 'bg-sidebar-accent font-medium text-foreground' : 'text-sidebar-muted',
          )}
        >
          <span className="grid size-5 shrink-0 place-items-center rounded-full bg-accent text-[10px] font-medium text-foreground">{initials(who, 1) || '·'}</span>
          <span className="min-w-0 flex-1 truncate">{who || '我的'}</span>
        </Link>
      </div>
    </div>
  )
}
