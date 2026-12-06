import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/** AES-256-GCM. The key is 32 raw bytes; iv/tag travel with the ciphertext. */
export interface Sealed {
  iv: string
  tag: string
  ciphertext: string
  hint: string
}

export class ConnectorCrypto {
  readonly #key: Buffer

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('connector key must be 32 bytes')
    this.#key = key
  }

  seal(plain: string, hintSource: string): Sealed {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv)
    const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return {
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      hint: hintOf(hintSource),
    }
  }

  open(sealed: { iv: string; tag: string; ciphertext: string }): string {
    const decipher = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(sealed.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, 'base64')), decipher.final()]).toString('utf8')
  }
}

/** Only the last four characters are ever shown. */
export function hintOf(value: string): string {
  const trimmed = value.trim()
  return trimmed.length <= 4 ? '••••' : `••••${trimmed.slice(-4)}`
}

/** Base64 or hex, 32 bytes either way. */
export function parseKey(raw: string): Buffer {
  const text = raw.trim()
  const base64 = Buffer.from(text, 'base64')
  if (base64.length === 32) return base64
  const hex = Buffer.from(text, 'hex')
  if (hex.length === 32) return hex
  throw new Error('connector key must decode to 32 bytes (base64 or hex)')
}
