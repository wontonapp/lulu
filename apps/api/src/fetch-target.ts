import { lookup as dnsLookup } from 'node:dns/promises'
import net from 'node:net'

import type { ErrorCategory } from '@cellar/shared'

import { allowedBy, isPublicAddress, parseCidr, WebhookError, type Cidr } from './webhook.js'

/** Never reachable through web.fetch, even with an allowlist entry. */
const HARD_DENY: Cidr[] = [
  '127.0.0.0/8',
  '0.0.0.0/8',
  '169.254.0.0/16',
  '::1/128',
  '::/128',
  'fe80::/10',
].map((net) => parseCidr(net)!)

function hardDenied(address: string): boolean {
  return allowedBy(address, HARD_DENY)
}

export interface FetchTarget {
  url: URL
  /** Every validated answer, in resolver order, for family fallback. */
  addresses: { address: string; family: 4 | 6 }[]
}

/**
 * Resolves a fetch URL and validates every answer. Unlike webhooks this never
 * trusts WEBHOOK_ALLOWED_NETS: the caller passes FETCH_ALLOWED_NETS, and the
 * hard-denied ranges stay blocked whatever that list says.
 */
export async function resolveFetchTarget(url: URL, allow: Cidr[]): Promise<FetchTarget> {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host === '') throw new WebhookError('bad_url', '地址里没有域名')
  const literal = net.isIP(host)
  let answers: { address: string; family: number }[]
  if (literal !== 0) {
    answers = [{ address: host, family: literal }]
  } else {
    try {
      answers = await dnsLookup(host, { all: true, verbatim: true })
    } catch {
      throw new WebhookError('unresolvable', '域名解析不了，检查一下地址或网络')
    }
  }
  if (answers.length === 0) throw new WebhookError('unresolvable', '域名解析不了，检查一下地址或网络')
  for (const answer of answers) {
    if (hardDenied(answer.address) || (!isPublicAddress(answer.address) && !allowedBy(answer.address, allow))) {
      throw new WebhookError('private', `这个地址在内网，出于安全不能抓取（${host} → ${answer.address}）`)
    }
  }
  return { url, addresses: answers.map((answer) => ({ address: answer.address, family: answer.family as 4 | 6 })) }
}

export function fetchErrorCategory(error: unknown): ErrorCategory {
  if (error instanceof WebhookError) {
    if (error.code === 'private') return 'blocked_address'
    if (error.code === 'bad_url') return 'invalid_input'
    return 'upstream_unavailable'
  }
  return 'tool_failed'
}
