import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, isApiError } from '@/lib/api'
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
    retry: false,
    staleTime: 60_000,
  })
}

export function useLogin() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: { username: string; password: string }) =>
      (await api<{ user: User }>('/api/auth/login', { method: 'POST', body: input })).user,
    onSuccess: (user) => {
      client.clear()
      client.setQueryData(meKey, user)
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
    mutationFn: (input: RegisterInput) => api<{ user: User }>('/api/auth/register', { method: 'POST', body: input }),
    onSuccess: (result) => {
      client.clear()
      client.setQueryData(meKey, result.user)
    },
  })
}

export function useLogout() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api<unknown>('/api/auth/logout', { method: 'POST', body: {} }),
    onSettled: () => {
      client.clear()
      window.location.assign('/login')
    },
  })
}

export function displayName(user: User | undefined | null): string {
  return user?.displayName?.trim() || user?.username || ''
}
