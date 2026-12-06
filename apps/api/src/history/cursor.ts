import { createHmac, timingSafeEqual } from 'node:crypto'

export interface Cursor {
  v: 1
  u: string
  t: 'search' | 'read'
  q?: string
  s?: string
  w?: string
  a?: string
  d?: 'before' | 'after'
  o?: number
  at?: number
  id?: string
  n?: string
}

/** Opaque cursors bound to the user and the exact query they came from. */
export class CursorCodec {
  readonly #key: string

  constructor(secret: string) {
    this.#key = secret
  }

  encode(cursor: Cursor): string {
    const body = Buffer.from(JSON.stringify(cursor)).toString('base64url')
    return `${body}.${this.#sign(body)}`
  }

  decode(raw: string | undefined, expected: Omit<Cursor, 'v'>): Cursor | null {
    if (!raw) return null
    const [body, signature] = raw.split('.')
    if (!body || !signature) return null
    if (!this.#matches(body, signature)) return null
    let parsed: Cursor
    try {
      parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Cursor
    } catch {
      return null
    }
    if (parsed.v !== 1) return null
    for (const key of ['u', 't', 'q', 's', 'w', 'a', 'd'] as const) {
      if ((parsed[key] ?? undefined) !== (expected[key] ?? undefined)) return null
    }
    return parsed
  }

  #sign(body: string): string {
    return createHmac('sha256', this.#key).update(body).digest('base64url').slice(0, 24)
  }

  #matches(body: string, signature: string): boolean {
    const want = Buffer.from(this.#sign(body))
    const got = Buffer.from(signature)
    return want.length === got.length && timingSafeEqual(want, got)
  }
}
