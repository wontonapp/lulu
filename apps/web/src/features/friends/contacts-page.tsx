import { IdCard, MoreHorizontal, Plus, Search, ShieldCheck, Star, X } from '@/components/icons'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'

import { AgentAvatar } from '@/features/agents/avatar'
import { RailShell } from '@/features/agents/rail-shell'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import type { ContactView } from '@cellar/shared'
import { describeError } from '@/lib/errors'

import { CardDialog } from './card-dialog'
import { useAcceptRequest, useContactSearch, useContacts, useDeclineRequest, useFriendRequest, useOpenDm, useRemoveFriend, useStarFriend, useTrustFriend, useUnblockUser } from './data'
import { MyCardDialog } from './my-card-dialog'
import { GroupRows } from '@/features/groups/group-list'

export function PersonRow({ contact, onOpen, onStar, onTrust, onRemove, onUnblock }: { contact: ContactView; onOpen: () => void; onStar?: () => void; onTrust?: () => void; onRemove?: () => void; onUnblock?: () => void }) {
  return (
    <div className="flex items-center gap-2.5 py-2">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5 text-left" onClick={onOpen}>
        <AgentAvatar src={contact.image} name={contact.name} className="size-9" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1 text-sm font-medium">
            <span className="truncate">{contact.name}</span>
            {contact.starred && <Star className="size-3 shrink-0 fill-current text-muted-foreground" />}
            {contact.trusted && <ShieldCheck className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="已信任" />}
          </span>
          <span className="block truncate text-xs text-muted-foreground">@{contact.username}</span>
        </span>
        {contact.unread > 0 && <span className="grid h-4 min-w-4 place-items-center rounded-full bg-unread px-1 text-[10px] text-unread-foreground">{contact.unread}</span>}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground" aria-label={`更多，${contact.name}`}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {onUnblock && <DropdownMenuItem onSelect={onUnblock}>取消拉黑</DropdownMenuItem>}
          {onStar && <DropdownMenuItem onSelect={onStar}>{contact.starred ? '取消星标' : '设成星标好友'}</DropdownMenuItem>}
          {onTrust && <DropdownMenuItem onSelect={onTrust}>{contact.trusted ? '取消信任' : '信任这个好友'}</DropdownMenuItem>}
          {onRemove && <DropdownMenuItem onSelect={onRemove} className="text-destructive">删除好友</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export function ContactsPage() {
  const navigate = useNavigate()
  const contacts = useContacts()
  const [query, setQuery] = useState('')
  const search = useContactSearch(query)
  const accept = useAcceptRequest()
  const decline = useDeclineRequest()
  const friendRequest = useFriendRequest()
  const star = useStarFriend()
  const trust = useTrustFriend()
  const remove = useRemoveFriend()
  const unblock = useUnblockUser()
  const openDm = useOpenDm()
  const [myCard, setMyCard] = useState(false)
  const [cardId, setCardId] = useState<string | null>(null)
  const card = search.data?.hits.find((hit) => hit.card.userId === cardId) ?? null

  const message = async (userId: string): Promise<void> => {
    try {
      const created = await openDm.mutateAsync(userId)
      navigate(`/dm/${created.taskId}`)
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : '打不开私聊')
    }
  }

  const data = contacts.data
  const pending = data?.requests ?? []
  const blockedBy = data?.blockedBy ?? []

  const friendCount = data?.contacts.filter((contact) => contact.status === 'accepted').length ?? 0
  // Phones keep these in the header; on desktop they sit beside the search box, in the content column.
  const actions = (
    <>
      <Button variant="outline" size="sm" className="gap-1 md:h-9" onClick={() => setMyCard(true)}>
        <IdCard /> 我的名片
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className="gap-1 md:h-9">
            <Plus /> 建群
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={friendCount === 0} onSelect={() => navigate('/group/new')}>
            拉好友建群
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate('/group/face')}>面对面建群</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )

  return (
    <RailShell>
      <div className="flex h-full min-h-0 flex-col">
      <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col">
        <PageHeader title="通讯录">
          <div className="flex items-center gap-2 md:hidden">{actions}</div>
        </PageHeader>
        <div className="flex shrink-0 items-center gap-2 px-4 pt-3">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="按名字或用户名找人" className="pl-8" />
            {query !== '' && (
              <button type="button" className="absolute top-2.5 right-2.5 text-muted-foreground" onClick={() => setQuery('')} aria-label="清空">
                <X className="size-4" />
              </button>
            )}
          </div>
          <div className="hidden items-center gap-2 md:flex">{actions}</div>
        </div>

        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pb-8">
          {query.trim() !== '' ? (
            <section className="mt-3">
              {search.isPending && <p className="py-6 text-center text-xs text-muted-foreground">找人中</p>}
              {search.data?.hits.length === 0 && <p className="py-6 text-center text-xs text-muted-foreground">没有这个人</p>}
              {search.data?.hits.map((hit) => (
                <div key={hit.card.userId} className="flex items-center gap-2.5 border-b py-2 last:border-b-0">
                  <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5 text-left" onClick={() => setCardId(hit.card.userId)}>
                    <AgentAvatar src={hit.card.image} name={hit.card.name} className="size-9" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{hit.card.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">@{hit.card.username} · {hit.card.description}</span>
                    </span>
                  </button>
                  <Button
                    size="sm"
                    variant={hit.status === 'accepted' ? 'default' : 'outline'}
                    disabled={hit.status === 'pending_out' || hit.status === 'blocked' || friendRequest.isPending}
                    onClick={() => {
                      if (hit.status === 'accepted') void message(hit.card.userId)
                      else if (hit.status === null) {
                        friendRequest.mutate(hit.card.userId, {
                          onSuccess: () => toast.success('请求已发出，等对方同意'),
                          onError: (failure) => toast.error(describeError(failure).title, { description: describeError(failure).hint }),
                        })
                      } else setCardId(hit.card.userId)
                    }}
                  >
                    {hit.status === 'accepted' ? '发消息' : hit.status === 'pending_out' ? '已发送' : hit.status === 'pending_in' ? '待你同意' : hit.status === 'blocked' ? '已拉黑' : '加好友'}
                  </Button>
                </div>
              ))}
            </section>
          ) : (
            <>
              <section className="mt-4">
                <h2 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">群聊</h2>
                <GroupRows variant="list" className="mt-1.5 divide-y rounded-xl border bg-card px-3" />
              </section>

              {pending.length > 0 && (
                <section className="mt-4">
                  <h2 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">新的好友请求</h2>
                  <div className="mt-1.5 divide-y rounded-xl border bg-card px-3">
                  {pending.map((request) => (
                    <div key={request.userId} className="flex items-center gap-2.5 py-2">
                      <AgentAvatar src={request.image} name={request.name} className="size-9" />
                      <span className="min-w-0 flex-1 truncate text-sm">{request.name} <span className="text-xs text-muted-foreground">@{request.username}</span></span>
                      <Button size="sm" onClick={() => accept.mutate(request.userId, { onSuccess: () => toast.success('已加为好友', { position: 'bottom-center' }) })}>同意</Button>
                      <Button size="sm" variant="ghost" onClick={() => decline.mutate(request.userId)}>拒绝</Button>
                    </div>
                  ))}
                  </div>
                </section>
              )}

              <section className="mt-4">
                <h2 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">好友</h2>
                {contacts.isPending && <p className="py-6 text-center text-xs text-muted-foreground">加载中</p>}
                {data && data.contacts.length === 0 && <p className="py-6 text-center text-xs text-muted-foreground">还没有好友</p>}
                <div className={(data?.contacts.length ?? 0) > 0 ? 'mt-1.5 divide-y rounded-xl border bg-card px-3' : undefined}>
                  {data?.contacts.map((contact) => (
                    <PersonRow
                      key={contact.userId}
                      contact={contact}
                      onOpen={() => void message(contact.userId)}
                      onStar={() => star.mutate({ userId: contact.userId, starred: !contact.starred })}
                      onTrust={contact.status === 'accepted' ? () => trust.mutate({ userId: contact.userId, trusted: !contact.trusted }) : undefined}
                      onRemove={() => remove.mutate(contact.userId, { onSuccess: () => toast.success('已删好友') })}
                      {...(contact.status === 'blocked' ? { onUnblock: () => unblock.mutate(contact.userId, { onSuccess: () => toast.success('已取消拉黑') }) } : {})}
                    />
                  ))}
                </div>
              </section>

              {data && data.outgoing.length > 0 && (
                <section className="mt-4">
                  <h2 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">等对方同意</h2>
                  {data.outgoing.map((one) => (
                    <p key={one.userId} className="py-1.5 text-sm text-muted-foreground">{one.name} · @{one.username}</p>
                  ))}
                </section>
              )}

              {blockedBy.length > 0 && (
                <section className="mt-4">
                  <h2 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">对方拉黑了你</h2>
                  {blockedBy.map((one) => (
                    <p key={one.userId} className="py-1.5 text-sm text-muted-foreground">{one.name} · @{one.username}</p>
                  ))}
                </section>
              )}

            </>
          )}
        </div>
      </div>
      </div>
      <MyCardDialog card={data?.me ?? null} open={myCard} onOpenChange={setMyCard} />
      <CardDialog card={card?.card ?? null} status={card?.status ?? null} starred={card?.starred ?? false} trusted={card?.trusted ?? false} open={cardId !== null} onOpenChange={(next) => { if (!next) setCardId(null) }} />
    </RailShell>
  )
}
