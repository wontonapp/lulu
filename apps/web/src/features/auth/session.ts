import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { publishAccount } from '@/lib/account-sync'
import { api, isApiError } from '@/lib/api'
import { dropCache, setCacheOwner } from '@/lib/query-cache'
import type { User } from '@/lib/types'

export const meKey = ['me'] as const

export type Me = User

export function useMe() {
  return useQuery({
    queryKey: meKey,
    // Signed out is a state, not an error: null means "go to /login".
    queryFn: async (): Promise<Me | null> => {
      try {
        const body = await api<{ user: User | null }>('/api/auth/me?optional=1')
        return body.user ? body.user : null
      } catch (error) {
        if (isApiError(error, 'unauthorized')) return null
        throw error
      }
    },
    staleTime: 60_000,
    // The one request that must run while a restored snapshot is frozen.
    networkMode: 'always',
  })
}

export function useLogin() {
  const client = useQueryClient()
  return useMutation({
    networkMode: 'always',
    mutationFn: async (input: { username: string; password: string }) =>
      (await api<{ user: User }>('/api/auth/login', { method: 'POST', body: input })).user,
    onSuccess: async (user) => {
      await dropCache(client).catch(() => undefined)
      setCacheOwner(user.id)
      client.setQueryData(meKey, user)
      publishAccount({ type: 'switch', owner: user.id })
    },
  })
}

export interface RegisterInput {
  username: string
  password: string
  displayName?: string
}


export function useRegister() {
  const client = useQueryClient()
  return useMutation({
    networkMode: 'always',
    mutationFn: (input: RegisterInput) => api<{ user: User }>('/api/auth/register', { method: 'POST', body: input }),
    onSuccess: async (result) => {
      await dropCache(client).catch(() => undefined)
      setCacheOwner(result.user.id)
      client.setQueryData(meKey, result.user)
      publishAccount({ type: 'switch', owner: result.user.id })
    },
  })
}

export function useLogout() {
  const client = useQueryClient()
  return useMutation({
    networkMode: 'always',
    mutationFn: () => api<unknown>('/api/auth/logout', { method: 'POST', body: {} }),
    onSettled: async () => {
      await dropCache(client).catch(() => undefined)
      setCacheOwner(null)
      client.setQueryData(meKey, null)
      publishAccount({ type: 'logout' })
      window.location.assign('/login')
    },
  })
}

export function displayName(user: User | undefined | null): string {
  return user?.displayName?.trim() || user?.username || ''
}
