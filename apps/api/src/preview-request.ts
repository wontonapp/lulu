import type { FastifyRequest } from 'fastify'

import type { ApiConfig } from './config.js'
import { previewOrigin } from './preview-origin.js'

/**
 * The preview origin for the entry a request came through. The web app asks
 * for the same value so its frames and the signed links agree; without a
 * known entry the origin is the request host on the configured preview port.
 */
export function previewOriginFor(request: FastifyRequest, config: ApiConfig, publicEnabled: boolean): string | undefined {
  const proto = String(request.headers['x-forwarded-proto'] ?? 'http').split(',')[0]?.trim() || 'http'
  const host = String(request.headers['x-forwarded-host'] ?? request.headers.host ?? '').split(',')[0]?.trim()
  if (!host) return undefined
  const bare = host.replace(/:\d+$/, '')
  const tls = proto === 'https'
  return (
    previewOrigin(proto, bare, undefined, publicEnabled) ??
    `${proto}://${bare}:${tls ? config.previewPublicTlsPort : config.previewHttpPort}`
  )
}
