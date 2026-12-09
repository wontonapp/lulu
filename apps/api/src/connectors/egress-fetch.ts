import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

import { Agent, ProxyAgent } from 'undici'

import { resolveFetchTarget, type FetchTarget } from '../fetch-target.js'
import { isPublicAddress } from '../webhook.js'
import { ConnectorError } from './types.js'

export interface EgressOptions {
  /** Hard whitelist; every redirect hop is checked again. Origins match with port, bare hosts match any port. */
  allowed: Iterable<string> | (() => Iterable<string>)
  /** Redirects may leave the origin only without credentials. */
  credentials?: boolean
  /** Download and catalog traffic must stay HTTPS. */
  httpsOnly?: boolean
  /** Local tests reach loopback. */
  allowPrivate?: boolean
  /** OAuth discovery follows issuer metadata; the caller tightens later. */
  allowAny?: boolean | (() => boolean)
  /** Refuse redirects entirely (OAuth). */
  followRedirects?: boolean
  /** Controlled egress proxy; it owns DNS and the private/metadata deny rules. */
  proxy?: string
  /** Resolver seam for rebinding tests. */
  resolve?: (host: string) => Promise<string[]>
  /** Observe each response; OAuth preview keeps the resource_metadata URL. */
  onResponse?: (response: Response) => void
}

function pinned(target: FetchTarget): Agent {
  const first = target.addresses[0]!
  return new Agent({
    connect: {
      lookup: (_host, options, callback) => {
        if (options.all) callback(null, target.addresses)
        else callback(null, first.address, first.family)
      },
    },
  })
}

interface Permit { origin?: string; host?: string }

function entryOf(raw: string): Permit {
  const text = raw.trim().toLowerCase()
  if (text.includes('://')) {
    try {
      return { origin: new URL(text).origin }
    } catch {
      // Fall through to the host form.
    }
  }
  return { host: text.replace(/^\[|\]$/g, '').replace(/\.$/, '') }
}

function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

const REDIRECT = new Set([301, 302, 303, 307, 308])
const SAFE_HEADERS = /^(?:accept|content-type|user-agent$|sec-|accept-)/

/** Shared per proxy URL: one keep-alive pool instead of one per request. */
const proxies = new Map<string, ProxyAgent>()

function proxyFor(url: string): ProxyAgent {
  let agent = proxies.get(url)
  if (!agent) {
    agent = new ProxyAgent(url)
    proxies.set(url, agent)
  }
  return agent
}

/**
 * The only way connector code reaches the network. Direct dials are pinned to
 * the validated answer; when a controlled proxy is configured (production),
 * DNS and the private/metadata deny rules live in that proxy instead.
 */
export function createEgressFetch(options: EgressOptions): typeof fetch {
  const anyAllowed = (): boolean => typeof options.allowAny === 'function' ? options.allowAny() : options.allowAny === true
  const permitted = (url: URL): boolean => {
    const entries = [...(typeof options.allowed === 'function' ? options.allowed() : options.allowed)]
    return entries.some((raw) => {
      const permit = entryOf(raw)
      return permit.origin ? permit.origin === url.origin : permit.host === hostOf(url)
    })
  }
  const resolve = async (host: string): Promise<FetchTarget> => {
    const shown = isIP(host) === 6 ? `[${host}]` : host
    if (options.resolve) {
      const answers = await options.resolve(host)
      if (answers.length === 0) throw new ConnectorError('egress_blocked', `解析不了 ${host}`)
      return { url: new URL(`https://${shown}`), addresses: answers.map((address) => ({ address, family: isIP(address) as 4 | 6 })) }
    }
    try {
      return await resolveFetchTarget(new URL(`https://${shown}`), [])
    } catch (error) {
      if (!options.allowPrivate) throw new ConnectorError('egress_blocked', error instanceof Error ? error.message : String(error))
      const answers = isIP(host) !== 0 ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true })
      return { url: new URL(`https://${shown}`), addresses: answers.map((answer) => ({ address: answer.address, family: answer.family as 4 | 6 })) }
    }
  }

  return async (input, init) => {
    let current = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const { body: _body, headers: _headers, method: _method, ...restInit } = (init ?? {}) as RequestInit
    const request = input instanceof Request ? input : undefined
    let method = init?.method ?? request?.method ?? 'GET'
    let body = init?.body ?? request?.body
    for (let hop = 0; hop < 6; hop += 1) {
      if (!anyAllowed() && !permitted(current)) throw new ConnectorError('egress_blocked', `目的地没声明：${current.hostname}`)
      if (options.httpsOnly && current.protocol !== 'https:') throw new ConnectorError('egress_blocked', `只允许 HTTPS：${current.hostname}`)
      const useProxy = Boolean(options.proxy) && options.allowPrivate !== true
      const literal = isIP(hostOf(current))
      if (!options.allowPrivate && literal !== 0 && !isPublicAddress(hostOf(current))) {
        throw new ConnectorError('egress_blocked', `这个地址在内网：${current.hostname}`)
      }
      let target: FetchTarget | undefined
      let agent: Agent | undefined
      if (useProxy) {
        agent = undefined
      } else {
        target = await resolve(hostOf(current))
        if (!options.allowPrivate && target.addresses.some((entry) => !isPublicAddress(entry.address))) {
          throw new ConnectorError('egress_blocked', `这个地址在内网：${current.hostname}`)
        }
        agent = pinned(target)
      }
      const dispatcher = useProxy ? proxyFor(options.proxy!) : agent
      let response: Response
      try {
        response = await fetch(current.toString(), {
          ...restInit,
          method,
          body,
          headers: init?.headers ?? request?.headers,
          ...(body && typeof body === 'object' && 'getReader' in body ? { duplex: 'half' } : {}),
          redirect: 'manual',
          ...(dispatcher ? { dispatcher } : {}),
        } as RequestInit)
      } catch (error) {
        if (agent) void agent.close()
        throw new ConnectorError('connect_failed', `fetch failed: ${error instanceof Error ? (error.cause as Error)?.message ?? error.message : String(error)}`)
      }
      if (agent) void agent.close()
      options.onResponse?.(response)
      const location = response.headers.get('location')
      if (!location || !REDIRECT.has(response.status)) return response
      if (options.followRedirects === false) throw new ConnectorError('egress_blocked', `端点重定向到 ${location}，按策略不跟随`)
      const next = new URL(location, current)
      const dropsBody = response.status === 301 || response.status === 302 || response.status === 303
      if (options.credentials && next.origin !== current.origin) {
        const headers = new Headers(init?.headers ?? request?.headers)
        const unsafe = [...headers.keys()].filter((key) => !SAFE_HEADERS.test(key))
        if (unsafe.length > 0 || (!dropsBody && body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD')) {
          throw new ConnectorError('egress_blocked', `带凭据的请求不能跨源跳到 ${next.origin}`)
        }
        if (current.protocol === 'https:' && next.protocol === 'http:') {
          throw new ConnectorError('egress_blocked', '带凭据的请求不能降到 HTTP')
        }
      }
      if (dropsBody) {
        method = 'GET'
        body = undefined
      }
      current = next
    }
    throw new ConnectorError('egress_blocked', '重定向次数太多')
  }
}

export const CATALOG_HOSTS = [
  'registry.modelcontextprotocol.io',
  'api.mcp.github.com',
  'raw.githubusercontent.com',
  'api.github.com',
  'registry.npmjs.org',
]

export const DOWNLOAD_HOSTS = ['github.com', 'objects.githubusercontent.com', 'raw.githubusercontent.com', 'registry.npmjs.org']
