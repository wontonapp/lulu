import { useEffect } from 'react'

import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'

import { api, withQuery } from '@/lib/api'
import { creditsKey } from '@/lib/query-keys'

import type { AdminRow, Bounty, BountySummary, BountyTab, Delivery, Dispute, ItemPreview, Outcome, Payout, Source } from './types'

// Nothing here polls: a page reads once when it opens, and a successful action
// refreshes what it touched. News from other people arrives as a notification.
const root = ['bounties'] as const
export const listKey = (tab: BountyTab) => [...root, 'list', tab] as const
export const bountyKey = (id: string) => [...root, 'one', id] as const
export const deliveriesKey = (id: string) => [...root, 'deliveries', id] as const
export const adminKey = [...root, 'admin'] as const

const PAGE = 20

function refresh(client: QueryClient, ...keys: readonly (readonly unknown[])[]): Promise<unknown> {
  return Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })))
}

const base = (id: string): string => `/api/bounties/${encodeURIComponent(id)}`

export function useBountyList(tab: BountyTab) {
  return useInfiniteQuery({
    queryKey: listKey(tab),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api<{ bounties: BountySummary[]; nextCursor: string | null }>(withQuery('/api/bounties', { tab, limit: PAGE, cursor: pageParam })),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
}

export function useBounty(id: string) {
  return useQuery({
    queryKey: bountyKey(id),
    queryFn: async () => (await api<{ bounty: Bounty }>(base(id))).bounty,
  })
}

export function useDeliveries(id: string) {
  return useInfiniteQuery({
    queryKey: deliveriesKey(id),
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => api<{ deliveries: Delivery[]; nextCursor: number | null }>(withQuery(`${base(id)}/deliveries`, { limit: 50, cursor: pageParam })),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
}

/**
 * One delivery by id, looked for page after page of the list until it turns up or the list ends;
 * `searching` is true while it may still be on a page not read yet.
 */
export function useFindDelivery(query: ReturnType<typeof useDeliveries>, deliveryId: string | null | undefined): { delivery: Delivery | undefined; searching: boolean } {
  const delivery = deliveryId ? flatDeliveries(query.data).find((one) => one.id === deliveryId) : undefined
  const more = Boolean(deliveryId) && !delivery && query.hasNextPage && !query.isFetchNextPageError
  const { fetchNextPage, isFetchingNextPage } = query
  useEffect(() => {
    if (more && !isFetchingNextPage) void fetchNextPage()
  }, [more, isFetchingNextPage, fetchNextPage])
  return { delivery, searching: more }
}

export const flatDeliveries = (data: { pages: { deliveries: Delivery[] }[] } | undefined): Delivery[] => data?.pages.flatMap((page) => page.deliveries) ?? []

export function useSources(id: string) {
  return useInfiniteQuery({
    queryKey: [...root, 'sources', id] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api<{ sources: Source[]; nextCursor: string | null }>(withQuery(`${base(id)}/sources`, { limit: 50, cursor: pageParam })),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // The picker is a snapshot of what the taker owns now; reopening it asks again.
    gcTime: 0,
  })
}

/** Preview of one thing the taker could hand in; the address lasts 15 minutes, so it is read again whenever the box is opened. */
export function useSourcePreview(id: string, source: Pick<Source, 'kind' | 'ref'>) {
  return useQuery({
    queryKey: [...root, 'source-preview', id, source.kind, source.ref] as const,
    queryFn: () => api<{ previewUrl: string | null; expiresAt: string | null; mime: string }>(withQuery(`${base(id)}/sources/preview`, { kind: source.kind, ref: source.ref })),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
}

export function useDeliveryPreview(id: string, deliveryId: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: [...root, 'delivery-preview', id, deliveryId] as const,
    queryFn: async () => (await api<{ items: ItemPreview[] }>(`${base(id)}/deliveries/${encodeURIComponent(deliveryId)}/preview`)).items,
    staleTime: 0,
    gcTime: 0,
  })
}

export function useCreateBounty() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { title: string; description: string; reward: number; days: number; desiredForm?: string }) =>
      api<{ bounty: BountySummary }>('/api/bounties', { method: 'POST', body: input }),
    onSuccess: () => refresh(client, [...root, 'list'], creditsKey),
  })
}

/** One POST on a bounty; success refreshes the bounty, its deliveries and the lists. */
function action<T, V = void>(path: (id: string, input: V) => string, body: (input: V) => unknown, more: readonly (readonly unknown[])[] = []) {
  return function useAction(id: string) {
    const client = useQueryClient()
    return useMutation({
      mutationFn: (input: V) => api<T>(path(id, input), { method: 'POST', body: body(input) }),
      onSuccess: () => refresh(client, bountyKey(id), deliveriesKey(id), [...root, 'list'], ...more),
    })
  }
}

export const useTake = action<{ bounty: BountySummary }>((id) => `${base(id)}/take`, () => ({}))
export const useWork = action<{ taskId: string; taskUrl: string }>((id) => `${base(id)}/work`, () => ({}))
export const useCancel = action<{ bounty: Bounty }>((id) => `${base(id)}/cancel`, () => ({}), [creditsKey])
export const useSettle = action<{ bounty: BountySummary; payouts: Payout[] }, string>((id) => `${base(id)}/settle`, (deliveryId) => ({ deliveryId }), [creditsKey])
export const useDeliver = action<{ delivery: Delivery }, { items: { kind: string; ref: string }[]; note?: string }>((id) => `${base(id)}/deliveries`, (input) => input)
export const useReject = action<{ delivery: Delivery }, { deliveryId: string; reason: string }>(
  (id, input) => `${base(id)}/deliveries/${encodeURIComponent(input.deliveryId)}/reject`,
  (input) => ({ reason: input.reason }),
)
export const useOpenDispute = action<{ dispute: Dispute }, { deliveryId: string; statement: string }>(
  (id, input) => `${base(id)}/deliveries/${encodeURIComponent(input.deliveryId)}/dispute`,
  (input) => ({ statement: input.statement }),
)
export const useDisputeReply = action<{ dispute: Dispute }, string>((id) => `${base(id)}/dispute/statement`, (statement) => ({ statement }))

export function useDownload(id: string) {
  return useMutation({
    mutationFn: (deliveryId: string) => api<{ url: string; expiresAt: string }>(`${base(id)}/deliveries/${encodeURIComponent(deliveryId)}/download`, { method: 'POST', body: {} }),
  })
}

export function useAdminDisputes() {
  return useInfiniteQuery({
    queryKey: [...adminKey, 'list'] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api<{ bounties: AdminRow[]; nextCursor: string | null }>('/api/admin/bounties', { query: { status: 'disputed', limit: PAGE, cursor: pageParam } }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
}

export function useAdminBounty(id: string) {
  return useQuery({
    queryKey: [...adminKey, 'one', id] as const,
    queryFn: () => api<{ bounty: Bounty; dispute: Dispute; delivery: Delivery }>(`/api/admin/bounties/${encodeURIComponent(id)}`),
  })
}

export function useResolve(id: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { outcome: Outcome; note: string }) =>
      api<{ bounty: BountySummary; payouts: Payout[] }>(`/api/admin/bounties/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: input }),
    onSuccess: () => refresh(client, adminKey, bountyKey(id), [...root, 'list'], creditsKey),
  })
}
