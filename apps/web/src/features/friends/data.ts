import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { contactsKey, dmsKey, notificationsKey } from '@/lib/query-keys'

import { overviewKey } from '@/features/agents/data'
import { useLive } from '@/features/events/live'
import type { ContactSearchHit, ContactView, DmView, FriendCard } from '@cellar/shared'

import { api } from '@/lib/api'
import { useCacheVerified } from '@/lib/query-cache'

export { contactsKey } from '@/lib/query-keys'
export { dmsKey } from '@/lib/query-keys'


export interface ContactsPayload {
  contacts: ContactView[]
  requests: ContactView[]
  outgoing: ContactView[]
  blockedBy: ContactView[]
  me: FriendCard
}

export function useContacts() {
  const live = useLive()
  const verified = useCacheVerified()
  return useQuery({
    queryKey: contactsKey,
    queryFn: () => api<ContactsPayload>('/api/contacts'),
    enabled: verified,
    refetchInterval: live ? false : 15_000,
  })
}

export function useDms() {
  const live = useLive()
  const verified = useCacheVerified()
  return useQuery({
    queryKey: dmsKey,
    enabled: verified,
    queryFn: () => api<{ dms: { id: string; taskId: string; peer: { userId: string; name: string; image: string | null }; lastMessage: string | null; unread: number; takeover: boolean; typing: boolean; updatedAt: string }[] }>('/api/dms'),
    refetchInterval: live ? false : 60_000,
  })
}

export function useContactSearch(query: string) {
  return useQuery({
    queryKey: ['contact-search', query],
    queryFn: () => api<{ hits: ContactSearchHit[] }>('/api/contacts/search', { query: { q: query } }),
    enabled: query.trim() !== '',
  })
}

export function useCard(userId: string | null) {
  return useQuery({
    queryKey: ['card', userId],
    queryFn: () => api<{ card: FriendCard; status: string | null; starred: boolean; trusted: boolean }>(`/api/contacts/${encodeURIComponent(userId!)}/card`),
    enabled: userId !== null,
  })
}

function useContactMutation<TArg>(work: (arg: TArg) => Promise<unknown>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: work,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: contactsKey })
      void client.invalidateQueries({ queryKey: dmsKey })
      void client.invalidateQueries({ queryKey: ['contact-search'] })
      void client.invalidateQueries({ queryKey: ['dm'] })
      void client.invalidateQueries({ queryKey: ['card'] })
      void client.invalidateQueries({ queryKey: overviewKey })
      // A request notice goes read once it is answered; the red dot follows it.
      void client.invalidateQueries({ queryKey: notificationsKey })
    },
  })
}

export function useFriendRequest() {
  return useContactMutation((userId: string) => api('/api/contacts/requests', { method: 'POST', body: { userId } }))
}

export function useAcceptRequest() {
  return useContactMutation((userId: string) => api(`/api/contacts/requests/${encodeURIComponent(userId)}/accept`, { method: 'POST' }))
}

export function useDeclineRequest() {
  return useContactMutation((userId: string) => api(`/api/contacts/requests/${encodeURIComponent(userId)}/decline`, { method: 'POST' }))
}

export function useRemoveFriend() {
  return useContactMutation((userId: string) => api(`/api/contacts/${encodeURIComponent(userId)}`, { method: 'DELETE' }))
}

export function useStarFriend() {
  return useContactMutation((input: { userId: string; starred: boolean }) =>
    api(`/api/contacts/${encodeURIComponent(input.userId)}`, { method: 'PATCH', body: { starred: input.starred } }),
  )
}

export function useTrustFriend() {
  return useContactMutation((input: { userId: string; trusted: boolean }) =>
    api(`/api/contacts/${encodeURIComponent(input.userId)}`, { method: 'PATCH', body: { trusted: input.trusted } }),
  )
}

export function useBlockUser() {
  return useContactMutation((userId: string) => api(`/api/contacts/${encodeURIComponent(userId)}/block`, { method: 'POST' }))
}

export function useUnblockUser() {
  return useContactMutation((userId: string) => api(`/api/contacts/${encodeURIComponent(userId)}/block`, { method: 'DELETE' }))
}

export function useOpenDm() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (userId: string) => api<{ dmId: string; taskId: string }>(`/api/contacts/${encodeURIComponent(userId)}/dm`, { method: 'POST' }),
    onSettled: () => void client.invalidateQueries({ queryKey: dmsKey }),
  })
}

/** `since` keeps the unread boundary at the moment the thread was opened. */
export function useDm(taskId: string | null) {
  const live = useLive()
  const verified = useCacheVerified()
  return useQuery({
    queryKey: ['dm', taskId],
    queryFn: () => api<{ dm: DmView }>(`/api/dms/${encodeURIComponent(taskId!)}`),
    enabled: taskId !== null && verified,
    refetchInterval: live ? false : (query) => (query.state.data?.dm.typing ? 2_000 : 4_000),
  })
}

export function useSendDm(taskId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { text: string; attachments?: string[]; clientId: string; typing?: boolean }) =>
      api(`/api/dms/${encodeURIComponent(taskId)}/messages`, { method: 'POST', body: input }),
    onSettled: () => void client.invalidateQueries({ queryKey: ['dm', taskId] }),
  })
}

export function useMarkIntroSeen(taskId: string) {
  return useMutation({ mutationFn: () => api(`/api/dms/${encodeURIComponent(taskId)}/intro`, { method: 'POST' }) })
}

export function useHandback(taskId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api(`/api/dms/${encodeURIComponent(taskId)}/handback`, { method: 'POST' }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['dm', taskId] })
      void client.invalidateQueries({ queryKey: dmsKey })
    },
  })
}

export function useAskHuman(taskId: string) {
  return useMutation({ mutationFn: () => api(`/api/dms/${encodeURIComponent(taskId)}/ask-human`, { method: 'POST' }) })
}

export function useDraft(taskId: string) {
  return useMutation({ mutationFn: () => api<{ text: string }>(`/api/dms/${encodeURIComponent(taskId)}/draft`, { method: 'POST' }) })
}
