import { vi } from 'vitest'

/** The style as the server sends it. */
export interface WireStyle {
  connectorId: string
  skillName: string
  status: 'extracting' | 'ready' | 'failed'
  rule: string
  errorCategory?: string
  message?: string
  updatedAt: number
}

/** A server that keeps one speech style and a few installed skills, and remembers what it was asked. */
export interface StyleWorld {
  style: WireStyle | null
  skills: { id: string; name: string; enabled: boolean }[]
  requests: { method: string; url: string; body: Record<string, unknown> }[]
  /** Every write answers with a server error. */
  failWrites?: boolean
  /** Writes are refused with this category, as the server does for an empty skill. */
  refuseWith?: string
  /** Writes wait for this before they are answered. */
  gate?: Promise<void>
  /** The skill went away: refresh answers with no style, as the server does after clearing it. */
  gone?: boolean
}

export const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export const RULES = '先说结论，再补一句原因。少用语气词，不要堆感叹号。'

export const styleOf = (connectorId: string, skillName: string, status: WireStyle['status'] = 'ready', extra: Partial<WireStyle> = {}): WireStyle =>
  ({ connectorId, skillName, status, rule: status === 'ready' ? RULES : '', updatedAt: 1, ...extra })

export function connectorOf(skill: { id: string; name: string; enabled: boolean }) {
  return {
    id: skill.id, kind: 'skill', source: 'skill_git', catalogId: null, name: skill.name, ref: 'https://example.com/tone', version: '1',
    domains: [], tools: [], enabled: skill.enabled, status: 'active', error: null, hint: '', lastTestAt: null, createdAt: 1,
  }
}

export function stubStyleServer(world: StyleWorld, detail?: (id: string) => unknown): void {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    world.requests.push({ method, url, body })
    const later = (response: Response): Promise<Response> => (world.gate ? world.gate.then(() => response) : Promise.resolve(response))
    if (url.includes('/api/speech-style')) {
      if (method !== 'GET' && world.refuseWith) return Promise.resolve(json({ error: { code: 'speech_style_error', category: world.refuseWith, message: 'refused' } }, 409))
      if (method !== 'GET' && world.failWrites) return Promise.resolve(json({ error: { code: 'internal', message: 'boom' } }, 500))
      if (url.endsWith('/refresh')) {
        if (world.gone) { world.style = null; return later(json({ style: null }, 202)) }
        world.style = { ...world.style!, status: 'extracting', rule: '', updatedAt: 2 }
        delete world.style.errorCategory
        delete world.style.message
        return later(json({ style: world.style }, 202))
      }
      if (method === 'PUT') {
        const skill = world.skills.find((one) => one.id === body.connectorId)
        world.style = styleOf(String(body.connectorId), skill?.name ?? '', 'extracting')
        return later(json({ style: world.style }, 202))
      }
      if (method === 'DELETE') {
        world.style = null
        return later(json({ cleared: true }))
      }
      return Promise.resolve(json({ style: world.style }))
    }
    if (url.endsWith('/api/connectors')) return Promise.resolve(json({ connectors: world.skills.map(connectorOf), catalog: [] }))
    if (detail && url.includes('/api/connect/installed/')) return Promise.resolve(json(detail(decodeURIComponent(url.split('/').at(-1)!))))
    if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member' } }))
    if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { name: '三花', state: 'idle' }, chats: [], tasks: [] }))
    return Promise.resolve(json({}))
  }))
}

export function stubPhone(): void {
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
}

export const asked = (world: StyleWorld, method: string, suffix: string) =>
  world.requests.filter((one) => one.method === method && one.url.endsWith(suffix))

/** Buttons and marks that carry their meaning in an attribute, so rewording a label does not break a test. */
export const action = (name: string): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)
export const skillRow = (id: string): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>(`[data-skill="${id}"]`)
export const styleMark = (status: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-style-status="${status}"]`)
