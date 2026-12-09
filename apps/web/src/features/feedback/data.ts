import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { api } from '@/lib/api'

export type FeedbackStatus = 'new' | 'seen' | 'fixed' | 'wontfix'

export interface Feedback {
  id: string
  text: string
  page: string | null
  appVersion: string | null
  device: Record<string, unknown>
  images: string[]
  status: FeedbackStatus
  note: string
  user: { id: string; username: string | null; displayName: string | null }
  createdAt: string
  updatedAt: string
}

export function useFeedbackList(status: FeedbackStatus | '') {
  return useInfiniteQuery({
    queryKey: ['admin', 'feedback', status],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<{ feedback: Feedback[]; next: { at: number; id: string } | null }>(
        `/api/admin/feedback?${status ? `status=${status}&` : ''}${pageParam ? `before=${pageParam}` : ''}`,
      ),
    getNextPageParam: (last) => (last.next ? `${last.next.at}:${last.next.id}` : undefined),
    retry: false,
  })
}

export function useUpdateFeedback() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status, note }: { id: string; status?: FeedbackStatus; note?: string }) =>
      api<{ feedback: Feedback }>(`/api/admin/feedback/${id}`, { method: 'PATCH', body: { ...(status ? { status } : {}), ...(note !== undefined ? { note } : {}) } }),
    onSuccess: () => {
      toast('已保存')
      void client.invalidateQueries({ queryKey: ['admin', 'feedback'] })
    },
  })
}
