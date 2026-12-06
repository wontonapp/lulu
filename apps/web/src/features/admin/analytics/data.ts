import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'

export interface AnalyticsOverview {
  active: { day: number; week: number; month: number }
  signups: { day: string; users: number }[]
  retention: { cohort: string; size: number; weeks: number[] }[]
  lulu: { sent: number; replied: number; medianReplyMs: number | null }
  churn: { id: string; username: string; displayName: string; lastAt: number; last: { name: string; at: number }[] }[]
}

export interface FunnelStep {
  step: { event: string; props?: Record<string, string> }
  users: number
  dropped: number
}

export interface FeatureRow {
  feature: string
  users: number
  count: number
  events: { name: string; users: number; count: number }[]
}

export interface Catalog {
  features: { key: string; label: string }[]
  events: { name: string; feature: string }[]
  presets: string[]
}

export interface ExperimentVariant {
  name: string
  weight: number
}

export interface Experiment {
  id: string
  key: string
  name: string
  kind: 'experiment' | 'flag'
  status: 'draft' | 'running' | 'stopped'
  audience: 'all' | 'admins'
  rollout: number
  variants: ExperimentVariant[]
  exposed: number
  primary_metric: string | null
  starts_at: number | null
  ends_at: number | null
}

export interface VariantResult {
  name: string
  exposed: number
  converters: number
  rate: number
  rateCi95: [number, number]
  lift: number | null
  ci95: [number, number]
  pValue: number
  winProbability: number
  guardrails: { key: string; value: number; ratio: number }[]
}

export interface Results {
  experiment: Experiment
  primary: { type: string; event: string; windowDays: number } | null
  variants: VariantResult[]
  method: string
  caveat: string | null
  srm: { p: number; alarm: boolean }
}

export interface TimelineEvent {
  id: number
  name: string
  props: string
  path: string | null
  device: string | null
  at: number
  experiments: string | null
}

const BASE = '/api/admin/analytics'

export function useAnalyticsOverview(days: number) {
  return useQuery({ queryKey: ['admin', 'analytics', 'overview', days], queryFn: () => api<AnalyticsOverview>(`${BASE}/overview?days=${days}`), retry: false })
}

export function useFunnel(days: number, withinHours: number, steps: { event: string; props?: Record<string, string> }[] | null, preset?: string) {
  const params = new URLSearchParams({ days: String(days), withinHours: String(withinHours) })
  if (preset) params.set('preset', preset)
  else if (steps) params.set('steps', JSON.stringify(steps))
  return useQuery({
    queryKey: ['admin', 'analytics', 'funnel', days, withinHours, preset ?? '', JSON.stringify(steps)],
    queryFn: () => api<{ steps: FunnelStep[] }>(`${BASE}/funnel?${params}`),
    enabled: preset !== undefined || (steps !== null && steps.length > 0),
    retry: false,
  })
}

export function useFeatures(days: number) {
  return useQuery({ queryKey: ['admin', 'analytics', 'features', days], queryFn: () => api<{ features: FeatureRow[] }>(`${BASE}/features?days=${days}`), retry: false })
}

export function useCatalog() {
  return useQuery({ queryKey: ['admin', 'analytics', 'catalog'], queryFn: () => api<Catalog>(`${BASE}/catalog`), staleTime: Infinity })
}

export function useTimeline(userId: string | null) {
  return useQuery({
    queryKey: ['admin', 'analytics', 'timeline', userId],
    queryFn: () => api<{ user: { id: string; username: string; displayName: string }; events: TimelineEvent[] }>(`${BASE}/users/${encodeURIComponent(userId!)}/events`),
    enabled: userId !== null,
    retry: false,
  })
}

export function useExperiments() {
  return useQuery({ queryKey: ['admin', 'experiments'], queryFn: () => api<{ experiments: Experiment[] }>('/api/admin/experiments'), retry: false })
}

export function useResults(key: string | null) {
  return useQuery({
    queryKey: ['admin', 'experiment', key],
    queryFn: () => api<{ result: Results }>(`/api/admin/experiments/key/${encodeURIComponent(key!)}`),
    enabled: key !== null,
    retry: false,
  })
}

export function useExperimentMutations() {
  const client = useQueryClient()
  const invalidate = (): void => {
    void client.invalidateQueries({ queryKey: ['admin', 'experiments'] })
    void client.invalidateQueries({ queryKey: ['admin', 'experiment'] })
  }
  const create = useMutation({
    mutationFn: (input: Record<string, unknown>) => api<{ experiment: Experiment }>('/api/admin/experiments', { method: 'POST', body: input }),
    onSuccess: invalidate,
  })
  const status = useMutation({
    mutationFn: ({ id, status: next }: { id: string; status: 'draft' | 'running' | 'stopped' }) =>
      api(`/api/admin/experiments/${encodeURIComponent(id)}/status`, { method: 'POST', body: { status: next } }),
    onSuccess: invalidate,
  })
  return { create, status }
}
