import { canonicalJson } from '@cellar/shared'
import type { LedgerEvent } from './types'

function pemBody(pem: string): ArrayBuffer {
  const base64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const binary = atob(base64)
  const buffer = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buffer)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return buffer
}

/**
 * Offline check of an export. The API keeps `created_at` as a number so the
 * canonical bytes match the server; a filtered export (`complete:false`) only
 * verifies each event, its order and signature.
 */
export interface VerifyResult { status: 'ok' | 'invalid' | 'unavailable'; reason?: string }

export async function verifyLedger(events: LedgerEvent[], publicKeyPem: string, complete: boolean): Promise<VerifyResult> {
  const invalid = (reason: string): VerifyResult => ({ status: 'invalid', reason })
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    const reason = typeof window !== 'undefined' && !window.isSecureContext
      ? '这个地址不是 https，浏览器不提供验算；换 https 地址打开再试'
      : '这个浏览器不支持验算'
    return { status: 'unavailable', reason }
  }
  let key: CryptoKey
  try {
    key = await crypto.subtle.importKey('spki', pemBody(publicKeyPem), { name: 'Ed25519' }, false, ['verify'])
  } catch (error) {
    const name = (error as { name?: string }).name
    if (name === 'NotSupportedError' || error instanceof TypeError) {
      return { status: 'unavailable', reason: '这个浏览器不支持验算' }
    }
    return invalid('公钥格式不对')
  }
  let previous: LedgerEvent | undefined
  for (const [index, event] of events.entries()) {
    if (previous) {
      if (event.seq <= previous.seq) return invalid('序号不是递增的')
      if (complete && event.seq !== previous.seq + 1) return invalid('序号有缺口')
    } else if (complete && event.prev_hash !== '') {
      return invalid('起点不在创世')
    }
    if (complete) {
      if (event.prev_hash !== (previous?.hash ?? '')) return invalid('前后哈希对不上')
    } else if (previous && event.prev_hash === previous.hash && event.seq !== previous.seq + 1) {
      return invalid('跳过了序号')
    }
    const { hash, signature, ...rest } = event
    const text = canonicalJson(rest)
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
    if (digest !== hash) return invalid('哈希对不上')
    const signatureBytes = new Uint8Array(atob(signature).split('').map((char) => char.charCodeAt(0)))
    const valid = await crypto.subtle.verify('Ed25519', key, signatureBytes, new TextEncoder().encode(text))
    if (!valid) return invalid('签名对不上')
    previous = event
    void index
  }
  return { status: 'ok' }
}
