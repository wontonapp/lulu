import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { groupsKey } from '@/lib/query-keys'

import { overviewKey } from '@/features/agents/data'
import { useLive } from '@/features/events/live'
import type { FaceCodeView, GroupInvite, GroupLimitsPayload, GroupSummary, GroupView } from '@cellar/shared'

import { api } from '@/lib/api'
import { useCacheVerified } from '@/lib/query-cache'

export { groupsKey } from '@/lib/query-keys'


export function useGroups() {
  const live = useLive()
  const verified = useCacheVerified()
  return useQuery({
    queryKey: groupsKey,
    queryFn: () => api<{ groups: GroupSummary[]; invites: GroupInvite[] }>('/api/groups'),
    enabled: verified,
    refetchInterval: live ? false : 60_000,
  })
}

/** `since` keeps the unread boundary at the moment the chat was opened. */
export function useGroup(groupId: string | null) {
  const live = useLive()
  const verified = useCacheVerified()
  return useQuery({
    queryKey: ['group', groupId],
    queryFn: () => api<{ group: GroupView }>(`/api/groups/${encodeURIComponent(groupId!)}`),
    enabled: groupId !== null && verified,
    refetchInterval: live ? false : (query) => ((query.state.data?.group.typing.length ?? 0) > 0 ? 2_000 : 4_000),
  })
}


function useGroupMutation<TArg, TResult>(work: (arg: TArg) => Promise<TResult>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: work,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: groupsKey })
      void client.invalidateQueries({ queryKey: ['group'] })
      void client.invalidateQueries({ queryKey: overviewKey })
    },
  })
}

export function useCreateGroup() {
  return useGroupMutation((input: { name: string; memberIds: string[] }) => api<{ groupId: string; taskId: string }>('/api/groups', { method: 'POST', body: input }))
}

export function useJoinGroup(groupId: string) {
  return useGroupMutation(() => api(`/api/groups/${encodeURIComponent(groupId)}/join`, { method: 'POST' }))
}

export function useLeaveGroup(groupId: string) {
  return useGroupMutation((newOwnerId?: string) => api<{ dissolved: boolean }>(`/api/groups/${encodeURIComponent(groupId)}/leave`, { method: 'POST', body: newOwnerId ? { newOwnerId } : {} }))
}

export function useTransferGroup(groupId: string) {
  return useGroupMutation((userId: string) => api(`/api/groups/${encodeURIComponent(groupId)}/owner`, { method: 'POST', body: { userId } }))
}

export function useRenameGroup(groupId: string) {
  return useGroupMutation((name: string) => api(`/api/groups/${encodeURIComponent(groupId)}`, { method: 'PATCH', body: { name } }))
}

export function useAddGroupMember(groupId: string) {
  return useGroupMutation((userId: string) => api(`/api/groups/${encodeURIComponent(groupId)}/members`, { method: 'POST', body: { userId } }))
}

export function useRemoveGroupMember(groupId: string) {
  return useGroupMutation((userId: string) => api(`/api/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' }))
}

export function useTrustGroup(groupId: string) {
  return useGroupMutation((trusted: boolean) => api<{ trusted: boolean }>(`/api/groups/${encodeURIComponent(groupId)}/trust`, { method: 'PUT', body: { trusted } }))
}

export function useMuteGroup(groupId: string) {
  return useGroupMutation((muted: boolean) => api(`/api/groups/${encodeURIComponent(groupId)}/mute`, { method: 'POST', body: { muted } }))
}

export function useGroupLimits(groupId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['group-limits', groupId],
    queryFn: () => api<GroupLimitsPayload>(`/api/groups/${encodeURIComponent(groupId)}/limits`),
    enabled,
  })
}

export function useSaveGroupLimit(groupId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (points: number | null) => api<GroupLimitsPayload>(`/api/groups/${encodeURIComponent(groupId)}/limits`, { method: 'PUT', body: { points } }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['group-limits', groupId] })
      void client.invalidateQueries({ queryKey: ['group', groupId] })
    },
  })
}

export function useSendGroupMessage(groupId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { text: string; attachments?: string[]; clientId: string; typing?: boolean }) => api(`/api/groups/${encodeURIComponent(groupId)}/messages`, { method: 'POST', body: input }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['group', groupId] })
      void client.invalidateQueries({ queryKey: groupsKey })
    },
  })
}

export function useFaceInput() {
  return useMutation({
    mutationFn: (code: string) => api<FaceCodeView>('/api/groups/face', { method: 'POST', body: { code } }),
  })
}

export function useFacePoll(code: string | null) {
  const live = useLive()
  return useQuery({
    queryKey: ['group-face', code],
    queryFn: () => api<FaceCodeView>(`/api/groups/face/${encodeURIComponent(code!)}`),
    enabled: code !== null,
    refetchInterval: live ? false : 1_500,
    retry: false,
  })
}

export function useFaceEnter(code: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api<{ groupId: string }>(`/api/groups/face/${encodeURIComponent(code)}/enter`, { method: 'POST' }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: groupsKey })
    },
  })
}
