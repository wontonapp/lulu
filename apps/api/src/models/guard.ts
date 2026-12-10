import { lookup } from 'node:dns/promises'

import { isPublicAddress } from '../webhook.js'
import { ModelError } from './types.js'

/**
 * User providers go through the strict proxy: global unicast only. Magpie
 * bypasses the proxy for literal loopback, so loopback and LAN do not work.
 * Admin-owned platform providers pass `private` and skip this.
 */
export async function validateBaseUrl(raw: string): Promise<void> {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new ModelError('connect_failed', '地址不是合法 URL')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ModelError('connect_failed', '只收 http(s) 地址')
  if (url.username || url.password) throw new ModelError('connect_failed', '地址不能带账号密码')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isPublicAddress(host)) return
  if (/^[0-9.]+$/.test(host) || host.includes(':')) {
    throw new ModelError('connect_failed', `地址不允许：${host} 不是公网地址`)
  }
  const found = await lookup(host, { all: true, verbatim: true }).catch((error: Error) => {
    throw new ModelError('connect_failed', `解析不了 ${host}：${error.message}`)
  })
  const blocked = found.filter((row) => !isPublicAddress(row.address))
  if (found.length === 0) throw new ModelError('connect_failed', `${host} 没有解析结果`)
  if (blocked.length > 0) throw new ModelError('connect_failed', `地址不允许：${host} 解析到 ${blocked.slice(0, 3).map((row) => row.address).join('、')}`)
}
