import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { Bell } from '@/components/icons'
import { LinkStatus } from '@/components/network-status'
import { BAR_BUTTON, BAR_PILL } from '@/components/page-header'
import { AgentAvatar } from '@/features/agents/avatar'
import { useAgentChats, useAgentTasks } from '@/features/agents/data'
import { useNewTask } from '@/features/agents/open-side'
import { mergeTasks, TaskList } from '@/features/agents/task-list'
import { RailShell } from '@/features/agents/rail-shell'
import { useContacts, useDms, useOpenDm } from '@/features/friends/data'
import { GroupRows } from '@/features/groups/group-list'
import { cn } from '@/lib/utils'

import { useNotices } from './data'

/** The page shows the tasks most worth a look; the rest are one tap away. */
const TASKS_SHOWN = 5

const ROW = 'flex min-h-12 items-center gap-3 px-3 py-2 text-sm hover:bg-muted'

/** Tasks, friends and groups in one place; the phone bar's 消息 entry. */
export function MessagesPage() {
  const contacts = useContacts()
  const dms = useDms()
  const openDm = useOpenDm()
  const navigate = useNavigate()
  const requests = contacts.data?.requests ?? []
  const friends = contacts.data?.contacts ?? []
  const threads = dms.data?.dms ?? []
  const tasks = mergeTasks(useAgentChats().data ?? [], useAgentTasks().data ?? [])
  const fresh = useNewTask()
  const { unread } = useNotices()

  const open = async (userId: string): Promise<void> => {
    try {
      const created = await openDm.mutateAsync(userId)
      navigate(`/dm/${created.taskId}`)
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : '打不开私聊')
    }
  }

  return (
    <RailShell>
      <div className="relative mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto pb-6">
          <header data-bar className="flex h-(--bar) shrink-0 items-center justify-between pr-2 pl-4">
            <h1 className="text-lg font-medium">消息</h1>
            <div className="bar-end flex items-center gap-1">
              <Link to="/contacts" className={cn(BAR_PILL, 'inline-flex items-center text-sm text-muted-foreground')}>通讯录</Link>
              <Link to="/notifications" aria-label={unread > 0 ? `通知，${unread} 条未读` : '通知'} className={cn(BAR_BUTTON, 'relative')}>
                <Bell />
                {unread > 0 && (
                  <span className="absolute top-1 right-0.5 grid h-4 md:top-0 md:-right-0.5 min-w-4 place-items-center rounded-full bg-unread px-1 text-[10px] leading-4 text-unread-foreground">{unread > 99 ? '99+' : unread}</span>
                )}
              </Link>
              <LinkStatus />
            </div>
          </header>

          <div className={cn('mx-4 flex items-center justify-between px-1', tasks.length === 0 && 'mb-4')}>
            <h2 className="text-sm font-medium">任务</h2>
            <div className="flex items-center gap-4">
              <button type="button" data-track="side.new" disabled={fresh.pending} onClick={fresh.start} className="text-sm text-muted-foreground disabled:opacity-60">新建任务</button>
              <Link to="/tasks" className="text-sm text-muted-foreground">全部</Link>
            </div>
          </div>
          {tasks.length > 0 && (
            <section className="mx-4 mt-1 mb-5 divide-y overflow-hidden rounded-xl border bg-card">
              <TaskList items={tasks.slice(0, TASKS_SHOWN)} />
            </section>
          )}

          {requests.length > 0 && (
            <section className="mx-4 mb-4 overflow-hidden rounded-xl border bg-card">
              <Link to="/contacts" state={{ from: 'messages' }} className={ROW}>
                <span className="flex-1">新的好友请求</span>
                <span className="min-w-4 rounded-full bg-unread px-1.5 text-center text-[10px] leading-4 text-unread-foreground">{requests.length}</span>
              </Link>
            </section>
          )}

          <section className="mx-4 divide-y overflow-hidden rounded-xl border bg-card">
            {threads.map((thread) => (
              <Link key={thread.id} to={`/dm/${thread.taskId}`} className={ROW}>
                <AgentAvatar src={thread.peer.image} name={thread.peer.name} className="size-9" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{thread.peer.name}</span>
                  {thread.lastMessage && <span className="block truncate text-xs text-muted-foreground">{thread.lastMessage}</span>}
                </span>
                {thread.unread > 0 && <span className="min-w-4 rounded-full bg-unread px-1 text-center text-[10px] leading-4 text-unread-foreground">{thread.unread}</span>}
              </Link>
            ))}
            {friends.filter((friend) => !threads.some((thread) => thread.peer.userId === friend.userId)).map((friend) => (
              <button key={friend.userId} type="button" disabled={openDm.isPending} onClick={() => void open(friend.userId)} className={`${ROW} w-full text-left disabled:opacity-60`}>
                <AgentAvatar src={friend.image} name={friend.name} className="size-9" />
                <span className="min-w-0 flex-1 truncate">{friend.name}</span>
                {friend.unread > 0 && <span className="min-w-4 rounded-full bg-unread px-1 text-center text-[10px] leading-4 text-unread-foreground">{friend.unread}</span>}
              </button>
            ))}
            {threads.length === 0 && friends.length === 0 && (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">还没有消息。</p>
            )}
          </section>

          <div className="mx-4 mt-5 flex items-center justify-between px-1">
            <h2 className="text-sm font-medium">群聊</h2>
            <Link to="/group/new" className="text-sm text-muted-foreground">建群</Link>
          </div>
          <section className="mx-4 mt-1 overflow-hidden rounded-xl border bg-card">
            <div className="px-3">
              <GroupRows variant="list" />
            </div>
          </section>
        </div>
      </div>
    </RailShell>
  )
}
