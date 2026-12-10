import { flushSync } from 'react-dom'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'

import { api } from '@/lib/api'
import { describeError } from '@/lib/errors'

import { useCreateSideChat } from './data'

interface CreatedChat {
  chat: { id: string }
}

interface Pending {
  promise: Promise<string>
  id: string | null
}

let pending: Pending | null = null

/**
 * A new side chat is created behind an immediate page swap to `/side/new`:
 * anything typed while the request runs already belongs to that chat, so it
 * can never land in the conversation the reader came from. The pending entry
 * stays until the real page has mounted, then the URL is only replaced and
 * sends follow the new id.
 */
export function pendingSideChat(): Promise<string> | null {
  return pending?.promise ?? null
}

/** The id once the server answered, while its page is still arriving. */
export function pendingSideChatId(): string | null {
  return pending?.id ?? null
}

/** The real page is up; from now on sends use its own id. */
export function clearSideChat(id: string): void {
  if (pending?.id === id) pending = null
}

export function startSideChat(navigate: (to: string, options?: { replace?: boolean }) => void, create?: () => Promise<string>): Promise<string> {
  // The new page restores this draft key on mount; drop every account's old one.
  try {
    const names = Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index))
    for (const name of names) if (name?.startsWith('atelier.draft.') && name.endsWith('.new')) sessionStorage.removeItem(name)
  } catch {
    // Storage off: the composer state alone carries what was typed.
  }
  // A transition would keep the old composer live for a tick; the swap must
  // land before the reader can type.
  flushSync(() => navigate('/side/new'))
  if (!pending) {
    const request = create ? create() : api<CreatedChat>('/api/agent/chats', { method: 'POST', body: {} }).then((body) => body.chat.id)
    const entry: Pending = { promise: Promise.resolve(''), id: null }
    entry.promise = request
      .then((id) => {
        entry.id = id
        navigate(`/side/${id}`, { replace: true })
        return id
      })
      .catch((failure: unknown) => {
        if (pending === entry) pending = null
        throw failure
      })
    pending = entry
  }
  return pending.promise
}

/** "New task" wherever it is offered: a side chat, opened at once; a failure says so where it was asked for. */
export function useNewTask(): { start: () => void; pending: boolean } {
  const create = useCreateSideChat()
  const navigate = useNavigate()
  return {
    pending: create.isPending,
    start: () => {
      startSideChat(navigate, async () => (await create.mutateAsync()).chat.id).catch((failure: unknown) => {
        const copy = describeError(failure)
        toast.error(copy.title, { description: copy.hint })
      })
    },
  }
}
