import { useQuery } from '@tanstack/react-query'

import sources from '../../../../deploy/preview-sources.json'
import { api } from './api'

/**
 * Path links are signed by path alone, so they work on any host. They always
 * point at a preview origin, never the app: a published page must not be able
 * to read this app's DOM or call `/api` with the viewer's cookies.
 *
 * The origin comes from the API (`/api/preview-origin`), the same value the
 * signed links are minted with, so a non-default port cannot drift. The entry
 * list below only backs the first paint and https name mapping.
 */
declare const __PUBLIC_ENABLED__: boolean

const HTTP_PREVIEW_PORT = 3027
const TLS_PREVIEW_PORT = 3025

function httpsPreviewHost(name: string, port: string, publicEnabled: boolean, sourceList = sources): string | undefined {
  // Match the full host, port included: the preview may be another port, or
  // even the default 443, on the same hostname.
  const here = new URL(`https://${name}${port === '' ? '' : `:${port}`}`).host
  for (const entry of sourceList.parents) {
    if (!publicEnabled && entry.public === true) continue
    const parent = new URL(entry.parent)
    if (parent.protocol === 'https:' && parent.host === here) return new URL(entry.preview).host
  }
  if (!publicEnabled) return undefined
  const pattern = sourceList.patterns.find((entry) => name.endsWith(entry.host.slice(1)) && name !== entry.host.slice(2))
  return pattern ? new URL(pattern.preview).host : undefined
}

export function previewSrc(
  url: string,
  origin?: string | null,
  here: URL | Location = window.location,
  publicEnabled = __PUBLIC_ENABLED__,
  sourceList = sources,
): string {
  try {
    const target = new URL(url, here.origin)
    if (!target.pathname.startsWith('/p/') && !target.pathname.startsWith('/s/')) return url
    const pathQuery = `${target.pathname}${target.search}`
    if (origin) return `${origin.replace(/\/$/, '')}${pathQuery}`
    const herePort = here.port || (here.protocol === 'https:' ? '443' : '80')
    const targetPort = target.port || (target.protocol === 'https:' ? '443' : '80')
    const legacy = target.origin === here.origin || target.protocol !== here.protocol || [herePort, '3020', '80', '443'].includes(targetPort)
    if (here.protocol === 'https:') {
      const host = httpsPreviewHost(here.hostname, here.port, publicEnabled, sourceList)
      if (host) return `https://${host}${pathQuery}`
      if (target.origin === `https://${here.hostname}:${TLS_PREVIEW_PORT}`) return url
      return `https://${here.hostname}:${TLS_PREVIEW_PORT}${pathQuery}`
    }
    const port = legacy ? HTTP_PREVIEW_PORT : target.port
    return `http://${here.hostname}:${port}${pathQuery}`
  } catch {
    return url
  }
}

/** The preview origin for this app entry; undefined until the API answers. */
export function usePreviewOrigin(): string | undefined {
  const query = useQuery({
    queryKey: ['preview-origin'],
    queryFn: () => api<{ origin?: string | null }>('/api/preview-origin'),
    staleTime: Infinity,
    retry: 1,
  })
  return query.data?.origin ?? undefined
}

/** Whether this preview opens at all; a dead gate is otherwise a blank frame. */
export function usePreviewHealth(origin: string | undefined, url: string | undefined) {
  return useQuery({
    queryKey: ['preview-health', origin, url],
    queryFn: () => api<{ ok: boolean; status: number }>('/api/preview-health', { query: { url } }),
    enabled: Boolean(origin && url),
    retry: false,
    staleTime: 15_000,
  })
}
