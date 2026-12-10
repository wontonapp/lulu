import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { styleKey } from '@/lib/query-keys'

/**
 * Everything the speech-style screens ask the server. Paths and wire field
 * names live here only; the screens see `StyleView`.
 */
export type StyleStatus = 'extracting' | 'ready' | 'failed'

export interface StyleView {
  /** The id of the installed skill (connector) the style comes from. */
  skillId: string
  name: string
  status: StyleStatus
  /** The speaking rules the model distilled from the skill, as plain text. */
  rules: string
  category?: string
  message?: string
  updatedAt: number
}

interface WireStyle {
  connectorId: string
  skillName: string
  status: StyleStatus
  rule: string
  errorCategory?: string
  message?: string
  updatedAt: number
}

function view(wire: WireStyle): StyleView {
  return {
    skillId: wire.connectorId,
    name: wire.skillName,
    status: wire.status,
    rules: wire.rule,
    updatedAt: wire.updatedAt,
    ...(wire.errorCategory ? { category: wire.errorCategory } : {}),
    ...(wire.message ? { message: wire.message } : {}),
  }
}

export function useSpeechStyle() {
  return useQuery({
    queryKey: styleKey,
    queryFn: async () => {
      const { style } = await api<{ style?: WireStyle | null }>('/api/speech-style')
      return style ? view(style) : null
    },
  })
}

/**
 * The style and the skill pages that show whether a skill is the style both change with it.
 * The skill list too: the server drops a style whose skill was switched off or removed elsewhere.
 */
function refresh(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: styleKey })
  void client.invalidateQueries({ queryKey: ['connect'] })
  void client.invalidateQueries({ queryKey: ['connectors'] })
}

export function useSetSpeechStyle() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (skillId: string) => view((await api<{ style: WireStyle }>('/api/speech-style', { method: 'PUT', body: { connectorId: skillId } })).style),
    onSuccess: (style) => client.setQueryData(styleKey, style),
    onSettled: () => refresh(client),
  })
}

export function useClearSpeechStyle() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api<unknown>('/api/speech-style', { method: 'DELETE' }),
    onSuccess: () => client.setQueryData(styleKey, null),
    onSettled: () => refresh(client),
  })
}

/** Redo after a success and retry after a failure are the same request. */
export function useRefreshSpeechStyle() {
  const client = useQueryClient()
  return useMutation({
    // The server clears the style when its skill is off or gone, and answers with none.
    mutationFn: async () => {
      const { style } = await api<{ style: WireStyle | null }>('/api/speech-style/refresh', { method: 'POST' })
      return style ? view(style) : null
    },
    onSuccess: (style) => client.setQueryData(styleKey, style),
    onSettled: () => refresh(client),
  })
}
