import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { api } from '@/lib/api'
import { describeError } from '@/lib/errors'

import { decodeChat, encodeChat, overviewKey, toSide, type WireChat, type WireOverview } from './data'
import type { SideChat } from './model'

export const archivedKey = ['agent-archived-sides'] as const

interface Snapshot {
  overview: WireOverview | undefined
  archived: { chats: WireChat[] } | undefined
}

function snapshot(client: QueryClient): Snapshot {
  return { overview: client.getQueryData<WireOverview>(overviewKey), archived: client.getQueryData<{ chats: WireChat[] }>(archivedKey) }
}

/** Takes back one chat's change only: another chat's change may have landed in the lists since. */
function undo(client: QueryClient, change: SideChange, before: Snapshot): void {
  const id = change.chat.id
  const setArchived = (next: (chats: WireChat[]) => WireChat[]): void => {
    client.setQueryData<{ chats: WireChat[] }>(archivedKey, (old) => old && { chats: next(old.chats) })
  }
  if ('pinned' in change) {
    const unpin = (chats: WireChat[]): WireChat[] => chats.map((row) => (row.id === id ? { ...row, pinned: !change.pinned } : row))
    patchListed(client, unpin)
    setArchived(unpin)
    return
  }
  if (change.archived) {
    const row = before.overview?.chats.map(decodeChat).find((one) => one.id === id)
    if (row) patchListed(client, (chats) => (chats.some((one) => one.id === id) ? chats : [...chats, row]))
    return
  }
  const row = before.archived?.chats.find((one) => one.id === id)
  if (row) setArchived((chats) => (chats.some((one) => one.id === id) ? chats : [...chats, row]))
}

function patchListed(client: QueryClient, change: (chats: WireChat[]) => WireChat[]): void {
  client.setQueryData<WireOverview>(overviewKey, (old) => {
    if (!old) return old
    const before = old.chats.map(decodeChat)
    const after = change(before)
    // The total rides along so the "load the rest" pass does not start over.
    return { ...old, chats: after.map(encodeChat), ...(old.chatCount === undefined ? {} : { chatCount: old.chatCount + after.length - before.length }) }
  })
}

export function useArchivedSides(enabled = true) {
  return useQuery({
    queryKey: archivedKey,
    enabled,
    queryFn: () => api<{ chats: WireChat[] }>('/api/agent/chats', { query: { archived: 1 } }),
    select: (body) => body.chats.map(toSide),
  })
}

export type SideChange = { chat: SideChat } & ({ pinned: boolean } | { archived: boolean })

/**
 * Pin and archive show at once and are taken back if the server says no; the
 * failure toast carries the same change as its retry.
 */
export function useSideFlag() {
  const client = useQueryClient()
  const mutation = useMutation({
    mutationFn: ({ chat, ...flag }: SideChange) => api<unknown>(`/api/tasks/${encodeURIComponent(chat.id)}`, { method: 'PATCH', body: flag }),
    onMutate: async (change) => {
      await Promise.all([client.cancelQueries({ queryKey: overviewKey }), client.cancelQueries({ queryKey: archivedKey })])
      const before = snapshot(client)
      const { chat } = change
      if ('pinned' in change) {
        patchListed(client, (chats) => chats.map((row) => (row.id === chat.id ? { ...row, pinned: change.pinned } : row)))
        client.setQueryData<{ chats: WireChat[] }>(archivedKey, (old) => old && { chats: old.chats.map((row) => (row.id === chat.id ? { ...row, pinned: change.pinned } : row)) })
      } else if (change.archived) {
        patchListed(client, (chats) => chats.filter((row) => row.id !== chat.id))
      } else {
        client.setQueryData<{ chats: WireChat[] }>(archivedKey, (old) => old && { chats: old.chats.filter((row) => row.id !== chat.id) })
      }
      return before
    },
    onError: (error, change, before) => {
      if (before) undo(client, change, before)
      const copy = describeError(error)
      toast.error(copy.title, { description: copy.hint, action: { label: '重试', onClick: () => mutation.mutate(change) } })
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: overviewKey })
      void client.invalidateQueries({ queryKey: archivedKey })
    },
  })
  return mutation
}

/** Deleting cannot be undone, so nothing is removed from the lists until the server has done it. */
export function useDeleteSide() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<unknown>(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: overviewKey })
      void client.invalidateQueries({ queryKey: archivedKey })
    },
  })
}
