import { useState } from 'react'

import { Input } from '@/components/ui/input'
import { useContactSearch, useContacts } from '@/features/friends/data'
import { cn } from '@/lib/utils'

interface Match {
  userId: string
  name: string
  username: string
  friend: boolean
}

/**
 * Friend suggestions under a plain input. Friends come first; a typed name is
 * found through search and every pick stores the username, so a display name
 * never gets sent by accident.
 */
export function FriendPicker({
  id,
  value,
  onChange,
  placeholder = '好友名字或用户名',
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  const contacts = useContacts()
  const [focused, setFocused] = useState(false)
  const trimmed = value.trim()
  const query = trimmed.toLowerCase()
  const search = useContactSearch(trimmed)
  const friends: Match[] = (contacts.data?.contacts ?? [])
    .filter((contact) => contact.status === 'accepted')
    .map((contact) => ({ userId: contact.userId, name: contact.name, username: contact.username, friend: true }))
  const others: Match[] = (search.data?.hits ?? [])
    .filter((hit) => hit.status === null || hit.status === 'pending_out')
    .filter((hit) => !friends.some((friend) => friend.userId === hit.card.userId))
    .map((hit) => ({ userId: hit.card.userId, name: hit.card.name, username: hit.card.username, friend: false }))
  const matches = query === ''
    ? friends.slice(0, 6)
    : [
        ...friends.filter((friend) => friend.name.toLowerCase().includes(query) || friend.username.toLowerCase().includes(query)),
        ...others,
      ].slice(0, 6)
  const exact = matches.find((match) => match.username === trimmed)
  const namedByDisplay = trimmed !== '' && others.filter((other) => other.name === trimmed).length > 1
  const picked = matches.find((match) => match.username === trimmed)

  return (
    <div className="space-y-1.5">
      <Input
        id={id}
        // Settled picks show the nickname; focusing again brings the username back for editing.
        value={focused ? value : (picked?.name ?? value)}
        placeholder={placeholder}
        autoComplete="off"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(event) => onChange(event.target.value)}
      />
      {focused && (
        <div className="max-h-44 overflow-y-auto rounded-md border bg-card">
          {matches.map((match) => (
            <button
              key={match.userId}
              type="button"
              className={cn('flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-sm hover:bg-muted', exact?.userId === match.userId && 'bg-muted')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onChange(match.username)
                setFocused(false)
              }}
            >
              <span className="truncate">{match.name}</span>
              <span className="flex max-w-[60%] min-w-0 items-center gap-1.5">
                {!match.friend && <span className="shrink-0 text-[11px] text-warn">不是好友</span>}
                <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">@{match.username}</span>
              </span>
            </button>
          ))}
          {matches.length === 0 && trimmed === '' && <p className="px-2 py-1.5 text-xs text-muted-foreground">还没有好友，也可以直接填用户名。</p>}
          {trimmed !== '' && search.isSuccess && matches.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">找不到这个名字或用户名。</p>}
          {picked && !picked.friend && <p className="border-t px-2 py-1.5 text-xs text-warn">不是好友，会用「{picked.name}」@{picked.username}。</p>}
          {!picked && namedByDisplay && <p className="border-t px-2 py-1.5 text-xs text-muted-foreground">有几个人叫这个名字，点一个选用户名。</p>}
          {!picked && !namedByDisplay && trimmed !== '' && matches.length === 0 && <p className="border-t px-2 py-1.5 text-xs text-muted-foreground">会按「{trimmed}」发出去。</p>}
        </div>
      )}
    </div>
  )
}
