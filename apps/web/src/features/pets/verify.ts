import type { LedgerEvent } from './types'

/** Sorted-key JSON: the exact bytes the server hashed and signed. */
function canonical(event: Omit<LedgerEvent, 'hash' | 'signature'>): string {
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(event).sort()) sorted[key] = (event as unknown as Record<string, unknown>)[key]
  return JSON.stringify(sorted)
}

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
export async function verifyLedger(events: LedgerEvent[], publicKeyPem: string, complete: boolean): Promise<{ ok: boolean; reason?: string }> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return { ok: false, reason: '浏览器不支持验算' }
  const key = await crypto.subtle.importKey('spki', pemBody(publicKeyPem), { name: 'Ed25519' }, false, ['verify'])
  let previous: LedgerEvent | undefined
  for (const [index, event] of events.entries()) {
    if (previous) {
      if (event.seq <= previous.seq) return { ok: false, reason: '序号不是递增的' }
      if (complete && event.seq !== previous.seq + 1) return { ok: false, reason: '序号有缺口' }
    } else if (complete && event.prev_hash !== '') {
      return { ok: false, reason: '起点不在创世' }
    }
    if (complete) {
      if (event.prev_hash !== (previous?.hash ?? '')) return { ok: false, reason: '前后哈希对不上' }
    } else if (previous && event.prev_hash === previous.hash && event.seq !== previous.seq + 1) {
      return { ok: false, reason: '跳过了序号' }
    }
    const { hash, signature, ...rest } = event
    const text = canonical(rest)
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
    if (digest !== hash) return { ok: false, reason: '哈希对不上' }
    const signatureBytes = new Uint8Array(atob(signature).split('').map((char) => char.charCodeAt(0)))
    const valid = await crypto.subtle.verify('Ed25519', key, signatureBytes, new TextEncoder().encode(text))
    if (!valid) return { ok: false, reason: '签名对不上' }
    previous = event
    void index
  }
  return { ok: true }
}
