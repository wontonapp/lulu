import { lookup } from 'node:dns/promises'

import { allowedBy, isPublicAddress, parseCidr, type Cidr } from '../webhook.js'
import { ModelError } from './types.js'

/** Admin-decided LAN ranges; empty means public only. */
export function parseAllowNets(raw: string): { nets: Cidr[]; bad: string[] } {
  const nets: Cidr[] = []
  const bad: string[] = []
  for (const item of raw.split(/[\s,]+/)) {
    if (item.trim() === '') continue
    const net = parseCidr(item.trim())
    if (net) nets.push(net)
    else bad.push(item.trim())
  }
  return { nets, bad }
}

async function addresses(hostname: string): Promise<string[]> {
  try {
    const rows = await lookup(hostname, { all: true, verbatim: true })
    return rows.map((row) => row.address)
  } catch (error) {
    throw new ModelError('connect_failed', `解析不了 ${hostname}：${(error as Error).message}`)
  }
}

/**
 * Public https URL, optional path. Every address the name resolves to must be
 * public unless the admin allowed its range. Called on add and again before
 * every request (rebinding).
 */
export async function validateBaseUrl(raw: string, allow: Cidr[]): Promise<URL> {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new ModelError('connect_failed', '地址不是合法 URL')
  }
  const secure = url.protocol === 'https:'
  if (!secure && url.protocol !== 'http:') throw new ModelError('connect_failed', '只收 https 地址')
  if (url.username || url.password) throw new ModelError('connect_failed', '地址不能带账号密码')
  if (url.search || url.hash) throw new ModelError('connect_failed', '地址不要带参数或锚点')
  const host = url.hostname
  const literal = host.replace(/^\[|\]$/g, '')
  if (/^[0-9.]+$/.test(literal) || literal.includes(':')) {
    if (allowedBy(literal, allow) || (secure && isPublicAddress(literal))) return url
    throw new ModelError('connect_failed', `${literal} 是内网地址；管理员没放行`)
  }
  const found = await addresses(host)
  if (found.length === 0) throw new ModelError('connect_failed', `${host} 没有解析结果`)
  const blocked = found.filter((address) => (secure ? !isPublicAddress(address) : true) && !allowedBy(address, allow))
  if (blocked.length > 0) throw new ModelError('connect_failed', secure ? `${host} 解析到内网地址 ${blocked.slice(0, 3).join('、')}；管理员没放行` : `${host} 是 http 地址，管理员没放行`)
  return url
}

/** fetch that re-validates the target before each call. */
export function guardedFetch(allow: Cidr[]): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    await validateBaseUrl(url, allow)
    return fetch(input, init)
  }
}
