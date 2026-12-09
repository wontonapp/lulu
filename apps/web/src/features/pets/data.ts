import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { overviewKey, type WireOverview } from '@/features/agents/data'
import { useLive } from '@/features/events/live'
import { api, withQuery } from '@/lib/api'
import { useCacheVerified } from '@/lib/query-cache'
import { creditsKey, petsKey, potionsKey } from '@/lib/query-keys'
import { randomId } from '@/lib/random-id'
import { streamSse } from '@/lib/sse'

import type {
  AdminActivity,
  Activity,
  AdminOrder,
  AdminOrderJob,
  AdminOrderStep,
  Bounty,
  CreditEntry,
  Credits,
  StarterView,
  Item,
  MediaClip,
  Kind,
  LedgerExport,
  Order,
  Pet,
  Potion,
  QueueView,
  TaxChange,
  TaxRate,
} from './types'

export { creditsKey, petsKey, potionsKey } from '@/lib/query-keys'

export const entriesKey = ['pets', 'entries'] as const
export const designsKey = ['pets', 'designs'] as const
export const shopKey = (kind: string) => ['pets', 'shop', kind] as const
export const itemsKey = ['pets', 'item'] as const
export const itemKey = (id: string) => ['pets', 'item', id] as const
export const starterKey = ['pets', 'starter'] as const
export const activitiesKey = ['pets', 'activities'] as const
export const bountiesKey = (status: string, mine: string) => ['pets', 'bounties', status, mine] as const
export const ordersKey = ['pets', 'orders'] as const
export const adminItemsKey = (q: string, status: string, operator: string) => ['pets', 'admin-items', q, status, operator] as const
export const orderKey = (id: string) => ['pets', 'order', id] as const
export const adminOrdersKey = (q: string, status: string) => ['pets', 'admin-orders', q, status] as const
export const adminActivitiesKey = ['pets', 'admin-activities'] as const
export const taxesKey = ['pets', 'taxes'] as const

function refresh(client: QueryClient, ...keys: readonly (readonly unknown[])[]): void {
  for (const key of keys) void client.invalidateQueries({ queryKey: key })
}

export function useCredits(enabled = true) {
  return useQuery({
    queryKey: creditsKey,
    queryFn: () => api<Credits>('/api/mint/credits'),
    enabled,
    staleTime: 15_000,
  })
}

/** The statement pages by `seq`; a bad cursor only ever costs one empty page. */
export function useEntries(enabled = true) {
  return useInfiniteQuery({
    queryKey: entriesKey,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      api<{ entries: CreditEntry[]; nextCursor: number | null }>(withQuery('/api/mint/credits/entries', { limit: 30, cursor: pageParam })),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
  })
}

export function usePets(enabled = true) {
  const verified = useCacheVerified()
  return useQuery({ queryKey: petsKey, queryFn: async () => (await api<{ pets: Pet[] }>('/api/mint/pets')).pets, enabled: enabled && verified })
}

export function usePotions(enabled = true) {
  return useQuery({ queryKey: potionsKey, queryFn: async () => (await api<{ potions: Potion[] }>('/api/mint/potions')).potions, enabled })
}

export function useDesigns(enabled = true) {
  return useQuery({
    queryKey: designsKey,
    queryFn: async () => (await api<{ items: Item[] }>('/api/mint/items?mine=operator')).items,
    enabled,
  })
}

export function useShop(kind: Kind | 'all') {
  return useQuery({
    queryKey: shopKey(kind),
    queryFn: async () => (await api<{ items: Item[] }>(withQuery('/api/mint/shop', kind === 'all' ? {} : { kind }))).items,
  })
}

export function useItem(id: string | undefined) {
  return useQuery({
    queryKey: itemKey(id ?? ''),
    queryFn: async () => (await api<{ item: Item }>(`/api/mint/items/${id}`)).item,
    enabled: Boolean(id),
  })
}

/** There is no single-pet route; the list already holds everything needed. */
export function usePet(id: string | undefined) {
  const pets = usePets()
  return { ...pets, data: pets.data?.find((pet) => pet.id === id) }
}

export function useStarter() {
  return useQuery({
    queryKey: starterKey,
    queryFn: () => api<StarterView>('/api/mint/starter'),
  })
}

export function useActivities() {
  const live = useLive()
  return useQuery({
    queryKey: activitiesKey,
    queryFn: async () => (await api<{ activities: Activity[] }>('/api/activities')).activities,
    refetchInterval: live ? false : 60_000,
  })
}

/** Count for the sidebar dot: claimable daily rewards, if signed in. */
export function useClaimable(): number {
  const query = useActivities()
  return (query.data ?? []).filter((activity) => activity.eligible && !activity.claimed).length
}

export function useBounties(status: string, mine: string, enabled = true) {
  return useQuery({
    queryKey: bountiesKey(status, mine),
    queryFn: async () => (await api<{ bounties: Bounty[] }>(withQuery('/api/mint/bounties', { status, mine }))).bounties,
    enabled,
  })
}

export function useLedger(definitionId: string | undefined) {
  return useQuery({
    queryKey: ['pets', 'ledger', definitionId ?? ''],
    queryFn: () => api<LedgerExport>(withQuery('/api/mint/ledger/export', definitionId ? { definitionId } : {})),
    enabled: Boolean(definitionId),
  })
}

export function useOrders() {
  return useQuery({ queryKey: ordersKey, queryFn: async () => (await api<{ orders: Order[] }>('/api/mint/orders')).orders })
}

export function useOpenOrder() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { kind: Kind; request: { name: string; description?: string; actions?: { name: string; durationSec: number }[]; signatureNote?: string }; basePetId?: string; photo?: string }) =>
      api<{ order: Order }>('/api/mint/orders', { method: 'POST', body: input }),
    onSuccess: () => refresh(client, ordersKey, creditsKey, entriesKey),
  })
}

export function useDrinkPotion() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ potionId, petId }: { potionId: string; petId: string }) =>
      api<{ potion: Potion; pet: Pet }>(`/api/mint/potions/${potionId}/drink`, { method: 'POST', body: { petId } }),
    onSettled: () => refresh(client, potionsKey, petsKey),
  })
}

/** Reshoots one failed or pending background state; the mint is already paid. */
export function useRetryState() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ itemId, key }: { itemId: string; key: string }) =>
      api<{ item: Item }>(`/api/mint/items/${itemId}/states/${key}/retry`, { method: 'POST', body: {} }),
    onSettled: () => refresh(client, petsKey, itemsKey),
  })
}

export function useRevokeReuse() {
  return useMutation({
    mutationFn: (transformId: string) => api<{ stale: number }>('/api/admin/mint/reuse/revoke', { method: 'POST', body: { transformId } }),
  })
}

export function usePickStarter() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ pet: Pet }>(`/api/mint/starter/${id}`, { method: 'POST', body: {} }),
    // The main page reads the cached lists before its first fetch, so fill them
    // here or it sees the pre-pick empty pet list and bounces to /welcome.
    onSuccess: ({ pet }) => {
      client.setQueryData<Pet[]>(petsKey, (old) => [...(old ?? []).filter((one) => one.id !== pet.id), pet])
      client.setQueryData<WireOverview>(overviewKey, (old) =>
        old
          ? {
              ...old,
              agent: {
                ...old.agent,
                activePetId: pet.id,
                name: old.agent.name === '小助手' || old.agent.name === '噜噜' ? pet.name : old.agent.name,
                pet: { id: pet.id, name: pet.name, portrait: pet.portrait ?? null, portraitSmall: pet.portraitSmall ?? null },
              },
            }
          : old,
      )
      refresh(client, starterKey, petsKey, overviewKey)
      void client.invalidateQueries({ queryKey: ['round-history'] })
      void client.invalidateQueries({ queryKey: ['onboarding-guide'] })
    },
  })
}

export function useListPrice() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, authorPrice }: { id: string; authorPrice: number }) => api<{ item: Item }>(`/api/mint/items/${id}/list`, { method: 'POST', body: { authorPrice } }),
    onSuccess: (body) => client.setQueryData(itemKey(body.item.id), body.item),
    onSettled: () => refresh(client, designsKey, shopKey('all'), shopKey('character'), shopKey('transform')),
  })
}

export function useDelist() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ item: Item }>(`/api/mint/items/${id}/delist`, { method: 'POST', body: {} }),
    onSettled: () => refresh(client, designsKey, shopKey('all'), shopKey('character'), shopKey('transform'), itemKey('')),
  })
}

export function useTransferOperator() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, to, mode, price }: { id: string; to: string; mode: 'sale' | 'gift'; price?: number }) =>
      api<{ item: Item; fee: number }>(`/api/mint/items/${id}/operator`, { method: 'POST', body: { to, mode, ...(price === undefined ? {} : { price }) } }),
    onSettled: () => refresh(client, designsKey, creditsKey, entriesKey),
  })
}

export function useBuy() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, expectedPrice, recipient }: { id: string; expectedPrice: number; recipient?: string }) =>
      api<{ item?: Item; pet?: Pet; potion?: Potion }>(`/api/mint/items/${id}/buy`, {
        method: 'POST',
        body: { expectedPrice, ...(recipient ? { recipient } : {}) },
      }),
    onSettled: () => refresh(client, shopKey('all'), shopKey('character'), shopKey('transform'), itemsKey, creditsKey, entriesKey, petsKey, potionsKey),
  })
}

export function useClaim() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ claimed: boolean; rewards: unknown[] }>(`/api/activities/${id}/claim`, { method: 'POST', body: {} }),
    onSettled: () => refresh(client, activitiesKey, creditsKey, entriesKey, petsKey, potionsKey),
  })
}

export function useCreateBounty() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { title: string; credits: number }) => api<{ bounty: Bounty }>('/api/mint/bounties', { method: 'POST', body: input }),
    onSuccess: () => {
      refresh(client, ['pets', 'bounties'])
      refresh(client, creditsKey, entriesKey)
    },
  })
}

export function useBountyAction() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, action, deliverableRef }: { id: string; action: 'take' | 'deliver' | 'cancel'; deliverableRef?: string }) =>
      api<{ bounty: Bounty }>(`/api/mint/bounties/${id}/${action}`, { method: 'POST', body: deliverableRef ? { deliverableRef } : {} }),
    onSettled: () => refresh(client, ['pets', 'bounties'], creditsKey, entriesKey),
  })
}

export function useRejectDelivery() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, deliveryId }: { id: string; deliveryId: string }) =>
      api<{ bounty: Bounty }>(`/api/mint/bounties/${id}/deliveries/${deliveryId}/reject`, { method: 'POST', body: {} }),
    onSettled: () => refresh(client, ['pets', 'bounties']),
  })
}

export function useSettleBounty() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, deliveryId }: { id: string; deliveryId: string }) =>
      api<{ bounty: Bounty }>(`/api/mint/bounties/${id}/settle`, { method: 'POST', body: { deliveryId } }),
    onSettled: () => refresh(client, ['pets', 'bounties'], creditsKey, entriesKey),
  })
}

// Admin ------------------------------------------------------------------

export function useAdminActivities() {
  return useQuery({
    queryKey: adminActivitiesKey,
    queryFn: async () => (await api<{ activities: AdminActivity[] }>('/api/admin/activities')).activities,
  })
}

export function useAdminItemAction() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'freeze' | 'unfreeze' }) =>
      api<{ item: Item }>(`/api/mint/items/${id}/${action}`, { method: 'POST', body: {} }),
    onSettled: () => refresh(client, ['pets', 'admin-items'], itemsKey, shopKey('all')),
  })
}

export function useAdminGrant() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { username: string; amount: number; tradable: boolean }) =>
      api<{ userId: string; username: string; tradable: number; bound: number }>('/api/mint/admin/credits', { method: 'POST', body: input }),
    onSettled: () => refresh(client, creditsKey, entriesKey),
  })
}

export function useCreateActivity() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api<{ activity: AdminActivity }>('/api/admin/activities', { method: 'POST', body }),
    onSuccess: () => refresh(client, adminActivitiesKey, activitiesKey),
  })
}

export function useActivityAction() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'end' | 'grant-all' }) =>
      api<{ activity?: unknown; granted?: number; skipped?: number }>(`/api/admin/activities/${id}/${action}`, { method: 'POST', body: {} }),
    onSettled: () => refresh(client, adminActivitiesKey, activitiesKey),
  })
}

// Mints -------------------------------------------------------------------

export function useOrder(id: string | undefined) {
  return useQuery({
    queryKey: orderKey(id ?? ''),
    queryFn: async () => (await api<{ order: Order }>(`/api/mint/orders/${id}`)).order,
    enabled: Boolean(id),
  })
}

/**
 * Own order stream; the shared transport adds resume and backoff. It closes
 * once the order reaches a terminal status.
 */
export function useOrderEvents(id: string | undefined, enabled = true): 'live' | 'down' {
  const client = useQueryClient()
  const verified = useCacheVerified()
  const [state, setState] = useState<'live' | 'down'>('down')
  useEffect(() => {
    if (!id || !enabled || !verified) {
      setState('down')
      return
    }
    const controller = new AbortController()
    void streamSse({
      url: `/api/mint/orders/${id}/events`,
      signal: controller.signal,
      onOpen: () => setState('live'),
      onError: () => setState('down'),
      onFrame: (frame) => {
        if (frame.event === 'evicted') {
          setState('down')
          return true
        }
        const parsed = parseJson<{ order?: Order }>(frame.data)
        if (!parsed?.order) return
        client.setQueryData(orderKey(id), parsed.order)
        if (parsed.order.status === 'minted' || parsed.order.status === 'abandoned') return true
      },
    })
    return () => controller.abort()
  }, [client, id, enabled, verified])
  return state
}

function parseJson<T>(data: string): T | null {
  try {
    return JSON.parse(data) as T
  } catch {
    return null
  }
}

export function useStartDraft() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ order: Order; draftId?: string }>(`/api/mint/orders/${id}/drafts`, { method: 'POST', body: {} }),
    onSuccess: (body, id) => {
      client.setQueryData(orderKey(id), body.order)
      refresh(client, ordersKey, creditsKey, entriesKey)
    },
  })
}

export function useUpdateSignature() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, signature }: { id: string; signature: { name: string; durationSec: number; motion: string } }) =>
      api<{ order: Order }>(`/api/mint/orders/${id}/signature`, { method: 'POST', body: { signature } }),
    onSuccess: (body, vars) => {
      client.setQueryData(orderKey(vars.id), body.order)
      refresh(client, ordersKey)
    },
  })
}

export function useConfirmOrder() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, draftId, name }: { id: string; draftId: string; name: string }) =>
      api<{ order: Order; item: Item }>(`/api/mint/orders/${id}/confirm`, { method: 'POST', body: { draftId, name } }),
    onSuccess: (body, vars) => {
      client.setQueryData(orderKey(vars.id), body.order)
      refresh(client, ordersKey, petsKey, designsKey)
    },
  })
}

export function useContinueDraft() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, draftId }: { id: string; draftId: string }) =>
      api<{ order: Order }>(`/api/mint/orders/${id}/drafts/${draftId}/continue`, { method: 'POST', body: {} }),
    onSuccess: (body, vars) => {
      client.setQueryData(orderKey(vars.id), body.order)
      refresh(client, ordersKey)
    },
  })
}

export function useRecheckDraft() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, draftId }: { id: string; draftId: string }) =>
      api<{ order: Order }>(`/api/mint/orders/${id}/drafts/${draftId}/recheck`, { method: 'POST', body: {} }),
    onSuccess: (body, vars) => {
      client.setQueryData(orderKey(vars.id), body.order)
      refresh(client, ordersKey)
    },
  })
}

export function useAbandonOrder() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ order: Order }>(`/api/mint/orders/${id}/abandon`, { method: 'POST', body: {} }),
    onSuccess: (body, id) => {
      client.setQueryData(orderKey(id), body.order)
      refresh(client, ordersKey, creditsKey, entriesKey)
    },
  })
}

/**
 * Public queue with the SSE stream as the primary channel: on any error the
 * page falls back to polling and says the live feed is down.
 */
export function useQueueLive(): { data: QueueView | undefined; live: 'live' | 'down'; refresh: () => void } {
  const client = useQueryClient()
  const [live, setLive] = useState<'live' | 'down'>('down')
  const [manual, setManual] = useState(0)
  const query = useQuery({
    queryKey: ['pets', 'queue'],
    queryFn: () => api<QueueView>('/api/mint/queue'),
    refetchInterval: live === 'live' ? false : 5_000,
    refetchIntervalInBackground: false,
  })
  useEffect(() => {
    const controller = new AbortController()
    void streamSse({
      url: '/api/mint/queue/events',
      signal: controller.signal,
      onOpen: () => setLive('live'),
      onError: () => setLive('down'),
      onFrame: (frame) => {
        if (frame.event === 'evicted') {
          setLive('down')
          return true
        }
        const parsed = parseJson<{ queue?: QueueView }>(frame.data)
        if (parsed?.queue) client.setQueryData(['pets', 'queue'], parsed.queue)
      },
    })
    return () => controller.abort()
  }, [client, manual])
  return { data: query.data, live, refresh: () => setManual((value) => value + 1) }
}

/** Reconnect button: force a probe and replace the cached snapshot. */
export function useQueueProbe() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api<QueueView>('/api/mint/queue/probe', { method: 'POST' }),
    onSuccess: (view) => client.setQueryData(['pets', 'queue'], view),
  })
}

// Admin -------------------------------------------------------------------

export function useAdminItems(q: string, status: string, operator: string) {
  return useQuery({
    queryKey: adminItemsKey(q, status, operator),
    queryFn: async () => (await api<{ items: Item[] }>(withQuery('/api/admin/mint/items', { q, status, operator }))).items,
  })
}

export function useTaxes() {
  return useQuery({ queryKey: taxesKey, queryFn: () => api<{ rates: TaxRate[]; changes: TaxChange[] }>('/api/admin/mint/taxes') })
}

export function useSetTaxes() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (changes: { kind: Kind; slot: number; amount: number }[]) => api<{ rates: TaxRate[]; changes: TaxChange[] }>('/api/admin/mint/taxes/bulk', { method: 'POST', body: { changes } }),
    onSuccess: (body) => client.setQueryData(taxesKey, body),
    onSettled: () => refresh(client, taxesKey),
  })
}

export function useAdminOrders(q: string, status: string) {
  return useQuery({
    queryKey: adminOrdersKey(q, status),
    queryFn: async () => (await api<{ orders: AdminOrder[] }>(withQuery('/api/mint/admin/orders', { q, status }))).orders,
  })
}

export function useAdminOrderSteps(id: string | undefined) {
  return useQuery({
    queryKey: ['pets', 'admin-order', id ?? ''],
    queryFn: async () => (await api<{ steps: AdminOrderStep[]; jobs: AdminOrderJob[] }>(`/api/mint/admin/orders/${id}/steps`)),
    enabled: Boolean(id),
  })
}

export interface MachineEntry { id: string; tier: 'common' | 'rare' | 'hidden'; name: string; material: boolean; portrait: string | null; clip: MediaClip | null; probability: number; owned: boolean }
export interface Machine { id: string; title: string; kind: 'character' | 'transform'; category: 'basic' | 'potion' | 'theme'; color: string; price: number; ownedFrame: boolean; pity: { rareIn: number | null; hiddenIn: number | null }; entries: MachineEntry[]; total: number }
export interface OpenRecord { id: string; machineId: string; itemId: string; tier: string; duplicate: boolean; name: string; portrait: string | null; createdAt: string }

export function useMachines() {
  return useQuery({ queryKey: ['machines'], queryFn: () => api<{ machines: Machine[] }>('/api/mint/machines') })
}

export function useMachine(id: string) {
  return useQuery({ queryKey: ['machine', id], queryFn: () => api<{ machine: Machine }>(`/api/mint/machines/${id}`) })
}

export function useOpenMachine(id: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api<{ item: { manifest: { name: string }; portrait: string | null }; tier: string; duplicate: boolean; frame: boolean; progress: { owned: number; total: number }; pity: { rareIn: number | null; hiddenIn: number | null }; repeat: boolean; pet?: { id: string; name: string } }>(
        `/api/mint/machines/${id}/open`,
        { method: 'POST', body: { idempotencyKey: randomId() } },
      ),
    onSuccess: () => { refresh(client, ['machines'], ['opens'], creditsKey, petsKey, potionsKey); client.invalidateQueries({ queryKey: ['machine', id] }) },
  })
}

export function useOpens() {
  return useQuery({ queryKey: ['opens'], queryFn: () => api<{ opens: OpenRecord[] }>('/api/mint/opens') })
}

export interface ResaleRow { id: string; kind: string; price: number; mine: boolean; seller: string; asset: { id: string; name?: string; portrait?: string | null; transform?: { name: string; portrait?: string | null } } }

export function useResale() {
  return useQuery({ queryKey: ['resale'], queryFn: () => api<{ listings: ResaleRow[] }>('/api/mint/resale') })
}

export function useCancelResale() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ ok: boolean }>(`/api/mint/resale/${id}/cancel`, { method: 'POST' }),
    onSettled: () => refresh(client, ['pets'], ['potions'], ['resale']),
  })
}

export function useGift() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { kind: 'pet' | 'potion'; id: string; to: string }) => api<unknown>('/api/mint/gift', { method: 'POST', body: input }),
    onSettled: () => { refresh(client, ['pets'], ['potions']) },
  })
}

export function useSell() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { kind: 'pet' | 'potion'; id: string; price: number }) => api<{ id: string }>('/api/mint/resale', { method: 'POST', body: input }),
    onSettled: () => { refresh(client, ['pets'], ['potions'], ['resale']) },
  })
}

export function useBuyResale() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ ok: boolean; kind: 'pet' | 'potion'; id: string; name: string }>(`/api/mint/resale/${id}/buy`, { method: 'POST' }),
    onSettled: () => { refresh(client, ['pets'], ['potions'], ['resale'], creditsKey, entriesKey) },
  })
}

export interface TradeSide { kind: 'pet' | 'potion'; name: string; portrait: string | null }
export interface Trade { id: string; incoming: boolean; other: string; otherUsername: string; give: TradeSide; want: TradeSide; status: string; decidedAt: string | null; createdAt: string }

export function useTrades() {
  return useQuery({ queryKey: ['trades'], queryFn: () => api<{ trades: Trade[] }>('/api/mint/trades') })
}

export interface UserAsset { id: string; name: string; portrait: string | null; via?: string; transform?: { name: string; portrait?: string | null }; transferable: boolean; reason: string | null }

/** Another user's things, with a reason when one cannot be handed over. */
export function useUserAssets(to: string) {
  return useQuery({
    queryKey: ['user-assets', to],
    queryFn: () => api<{ user: { displayName: string }; pets: UserAsset[]; potions: UserAsset[] }>(`/api/mint/users/${encodeURIComponent(to)}/assets`),
    enabled: to.trim() !== '',
  })
}

export function useOfferTrade() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: Record<string, unknown>) => api<{ id: string }>('/api/mint/trades', { method: 'POST', body: input }),
    onSettled: () => client.invalidateQueries({ queryKey: ['trades'] }),
  })
}

export function useDecideTrade() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; accept: boolean }) => api<unknown>(`/api/mint/trades/${input.id}`, { method: 'POST', body: { accept: input.accept } }),
    onSettled: () => { refresh(client, ['pets'], ['potions']); client.invalidateQueries({ queryKey: ['trades'] }) },
  })
}

export function useCancelTrade() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<unknown>(`/api/mint/trades/${id}`, { method: 'DELETE' }),
    onSettled: () => client.invalidateQueries({ queryKey: ['trades'] }),
  })
}
