import { Link } from 'react-router'

import { AgentAvatar } from '@/features/agents/avatar'
import { RailShell } from '@/features/agents/rail-shell'
import { useContacts, useDms } from '@/features/friends/data'
import { GroupRows } from '@/features/groups/group-list'

const ROW = 'flex min-h-12 items-center gap-3 px-3 py-2 text-sm hover:bg-muted'

/** Friends and groups in one place; the phone bar's 消息 entry. */
export function MessagesPage() {
  const contacts = useContacts()
  const dms = useDms()
  const requests = contacts.data?.requests ?? []
  const friends = contacts.data?.contacts ?? []
  const threads = dms.data?.dms ?? []

  return (
    <RailShell active="messages">
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto pb-6">
          <header className="flex items-center justify-between px-4 pt-6 pb-4">
            <h1 className="text-lg font-medium">消息</h1>
            <Link to="/contacts" className="text-sm text-muted-foreground">通讯录</Link>
          </header>

          {requests.length > 0 && (
            <section className="mx-4 mb-4 overflow-hidden rounded-xl border bg-card">
              <Link to="/contacts" className={ROW}>
                <span className="flex-1">新的好友请求</span>
                <span className="min-w-4 rounded-full bg-unread px-1.5 text-center text-[10px] leading-4 text-white">{requests.length}</span>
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
                {thread.unread > 0 && <span className="min-w-4 rounded-full bg-unread px-1 text-center text-[10px] leading-4 text-white">{thread.unread}</span>}
              </Link>
            ))}
            {friends.filter((friend) => !threads.some((thread) => thread.peer.userId === friend.userId)).map((friend) => (
              <Link key={friend.userId} to="/contacts" className={ROW}>
                <AgentAvatar src={friend.image} name={friend.name} className="size-9" />
                <span className="min-w-0 flex-1 truncate">{friend.name}</span>
                {friend.unread > 0 && <span className="min-w-4 rounded-full bg-unread px-1 text-center text-[10px] leading-4 text-white">{friend.unread}</span>}
              </Link>
            ))}
            {threads.length === 0 && friends.length === 0 && (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">还没有消息。</p>
            )}
          </section>

          <div className="mx-4 mt-5 flex items-center justify-between px-1">
            <h2 className="text-sm font-medium">群</h2>
            <Link to="/contacts?new=group" className="text-sm text-muted-foreground">建群</Link>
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
