import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useEffect } from 'react'

import { api } from '@/lib/api'

import type { Card, Detail, LobbyBuild, Note, Submission, Vote } from './types'

export const lobbyKey = ['cobuild', 'lobby'] as const
export const buildKey = (id: string) => ['cobuild', 'build', id] as const
export const notesKey = (cardId: string) => ['cobuild', 'notes', cardId] as const
export const voteKey = (id: string) => ['cobuild', 'vote', id] as const
export const submissionKey = (id: string) => ['cobuild', 'submission', id] as const

/**
 * Other people claim, submit and vote while a page is open, and none of it
 * reaches a participant: the build's events go to the official lulu's task,
 * which only its owner may read. So the pages read again when the reader
 * comes back to them, and after their own writes; never on a timer.
 */
export function useFreshOnReturn(): void {
  const client = useQueryClient()
  useEffect(() => {
    // A tab coming back fires both; the second finds the first read in flight and joins it.
    const again = (): void => void client.invalidateQueries({ queryKey: ['cobuild'] }, { cancelRefetch: false })
    const shown = (): void => {
      if (document.visibilityState === 'visible') again()
    }
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', shown)
    return () => {
      window.removeEventListener('focus', again)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [client])
}

export function useLobby() {
  return useQuery({ queryKey: lobbyKey, queryFn: async () => (await api<{ builds: LobbyBuild[] }>('/api/cobuild')).builds })
}

export function useBuild(id: string) {
  return useQuery({ queryKey: buildKey(id), queryFn: () => api<Detail>(`/api/cobuild/${encodeURIComponent(id)}`) })
}

export function useNotes(cardId: string) {
  return useQuery({ queryKey: notesKey(cardId), queryFn: async () => (await api<{ notes: Note[] }>(`/api/cobuild/cards/${encodeURIComponent(cardId)}/notes`)).notes })
}

export function useVote(id: string) {
  return useQuery({ queryKey: voteKey(id), queryFn: async () => (await api<{ vote: Vote }>(`/api/cobuild/votes/${encodeURIComponent(id)}`)).vote })
}

export function useSubmission(id: string) {
  return useQuery({ queryKey: submissionKey(id), queryFn: () => api<{ submission: Submission; diff: string }>(`/api/cobuild/submissions/${encodeURIComponent(id)}`) })
}

/** Every write changes what the build page shows, so each one re-reads it, and whatever else it touched. */
function useBuildWrite<Input, Output>(buildId: string, write: (input: Input) => Promise<Output>, also: QueryKey[] = []) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: write,
    onSettled: () => {
      for (const queryKey of [buildKey(buildId), lobbyKey, ...also]) void client.invalidateQueries({ queryKey })
    },
  })
}

const card = (buildId: string, cardId: string): string => `/api/cobuild/${encodeURIComponent(buildId)}/cards/${encodeURIComponent(cardId)}`

export function useClaim(buildId: string) {
  return useBuildWrite(buildId, (cardId: string) => api<{ claimId: string; sideTaskId: string }>(`${card(buildId, cardId)}/claim`, { method: 'POST' }))
}

export function useRelease(buildId: string) {
  return useBuildWrite(buildId, (claimId: string) => api<{ released: true }>(`/api/cobuild/claims/${encodeURIComponent(claimId)}/release`, { method: 'POST' }))
}

export function useLike(buildId: string) {
  return useBuildWrite(buildId, (cardId: string) => api<{ likes: number }>(`${card(buildId, cardId)}/like`, { method: 'POST' }))
}

export function useAddNote(buildId: string, cardId: string) {
  return useBuildWrite(buildId, (text: string) => api<{ ok: true }>(`${card(buildId, cardId)}/notes`, { method: 'POST', body: { text } }), [notesKey(cardId)])
}

export interface Proposal {
  type: Card['type']
  title: string
  goal: string
  acceptance: string
  paths: string[]
  size: Card['size']
  needsDep: boolean
}

export function usePropose(buildId: string) {
  return useBuildWrite(buildId, (input: Proposal) => api<{ card: Card }>(`/api/cobuild/${encodeURIComponent(buildId)}/cards`, { method: 'POST', body: input }))
}

export function useBallot(buildId: string, voteId: string) {
  return useBuildWrite(buildId, (optionId: string) => api<{ voted: true }>(`/api/cobuild/votes/${encodeURIComponent(voteId)}/ballot`, { method: 'POST', body: { optionId } }), [voteKey(voteId)])
}

export function useReport(buildId: string, submissionId: string) {
  return useBuildWrite(
    buildId,
    (note: string) => api<{ rolledBack: boolean }>(`/api/cobuild/submissions/${encodeURIComponent(submissionId)}/report`, { method: 'POST', body: note === '' ? {} : { note } }),
    [submissionKey(submissionId)],
  )
}
