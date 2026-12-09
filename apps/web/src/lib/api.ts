/**
 * Thin fetch wrapper over the Atelier API (docs/api.md). Every failure becomes
 * an ApiError whose `code` is either a contract code or one of the transport
 * codes below, so screens can say what actually went wrong.
 */

/** A hung backend must not leave a spinner forever; uploads get longer. */
const TIMEOUT_MS = 20_000
const UPLOAD_TIMEOUT_MS = 10 * 60_000

export class ApiError extends Error {
  readonly code: string
  readonly status: number
  readonly detail: string | undefined
  /** Extra contract fields such as `similar` and `tips`. */
  readonly extra: Record<string, unknown>

  constructor(code: string, status: number, message: string, detail?: string, extra: Record<string, unknown> = {}) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.detail = detail
    this.extra = extra
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
  form?: FormData
  signal?: AbortSignal
  /** 0 disables the timeout. */
  timeoutMs?: number
  query?: Record<string, string | number | boolean | undefined | null>
  headers?: Record<string, string>
}

let unauthorizedHandler: (() => void) | null = null

/** Called once by the app shell; fires on any 401 outside the login call. */
export function onUnauthorized(handler: () => void): void {
  unauthorizedHandler = handler
}

export function notifyUnauthorized(): void {
  unauthorizedHandler?.()
}

export function withQuery(path: string, query?: RequestOptions['query']): string {
  if (!query) return path
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    params.set(key, String(value))
  }
  const text = params.toString()
  return text ? `${path}${path.includes('?') ? '&' : '?'}${text}` : path
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function toError(response: Response, body: unknown): ApiError {
  const status = response.status
  if (body && typeof body === 'object' && 'error' in body) {
    const error = (body as { error: unknown }).error
    if (error && typeof error === 'object' && 'code' in error) {
      const { code, message, ...extra } = error as { code: unknown; message?: unknown }
      return new ApiError(String(code), status, typeof message === 'string' ? message : String(code), undefined, extra)
    }
    // Fastify's own 404 for a route nobody registered yet.
    if (status === 404 && typeof error === 'string') {
      const message = 'message' in body ? String((body as { message: unknown }).message) : 'route not found'
      return new ApiError('not_wired', status, message)
    }
  }
  if (status === 401) return new ApiError('unauthorized', status, 'unauthorized')
  if (status === 404) return new ApiError('not_wired', status, typeof body === 'string' ? body.slice(0, 200) : 'not found')
  if (status === 502 || status === 503 || status === 504 || (status === 500 && !body)) {
    return new ApiError('api_down', status, `HTTP ${status}`, typeof body === 'string' ? body.slice(0, 400) : undefined)
  }
  return new ApiError('internal', status, `HTTP ${status}`, typeof body === 'string' ? body.slice(0, 400) : undefined)
}

export async function apiFetch(path: string, options: RequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { accept: 'application/json', ...options.headers }
  let body: BodyInit | undefined
  if (options.form) body = options.form
  else if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  const timeoutMs = options.timeoutMs ?? (options.form ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS)
  const timer = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : null
  const signals = [options.signal, timer].filter((s): s is AbortSignal => !!s)
  const signal = signals.length > 1 && 'any' in AbortSignal ? AbortSignal.any(signals) : (signals[0] ?? null)
  let response: Response
  try {
    response = await fetch(withQuery(path, options.query), {
      method: options.method ?? (body ? 'POST' : 'GET'),
      headers,
      body: body ?? null,
      credentials: 'same-origin',
      signal,
    })
  } catch (error) {
    if (timer?.aborted && !options.signal?.aborted) {
      throw new ApiError('timeout', 0, `no response in ${Math.round(timeoutMs / 1000)}s`)
    }
    if ((error as Error).name === 'AbortError') throw error
    throw new ApiError('network', 0, (error as Error).message || 'network error')
  }
  if (!response.ok) {
    const parsed = await readBody(response)
    const failure = toError(response, parsed)
    if (failure.code === 'unauthorized' && !path.startsWith('/api/auth/')) unauthorizedHandler?.()
    throw failure
  }
  return response
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await apiFetch(path, options)
  if (response.status === 204) return undefined as T
  const body = await readBody(response)
  if (typeof body === 'string') throw new ApiError('bad_response', response.status, 'expected JSON', body.slice(0, 200))
  return body as T
}

export function isApiError(error: unknown, code?: string): error is ApiError {
  return error instanceof ApiError && (code === undefined || error.code === code)
}

export type ErrorClass = 'transport' | 'server' | 'auth' | 'business'

const TRANSPORT_CODES = new Set(['network', 'timeout'])
const AUTH_CODES = new Set(['unauthorized', 'bad_ticket', 'bad_scope', 'cookie_conflict'])
const SERVER_CODES = new Set(['api_down', 'internal', 'bad_response'])

/**
 * One place decides how an error is handled: transport and 5xx retry and show
 * in the top status, auth handles sign-in, business codes speak in place.
 */
export function classifyError(error: unknown): ErrorClass {
  if (!(error instanceof ApiError)) return 'business'
  if (error.status === 401 || AUTH_CODES.has(error.code)) return 'auth'
  // A 4xx stays the request's fault even when the body was not our shape.
  if (error.status >= 400 && error.status < 500) return 'business'
  if (TRANSPORT_CODES.has(error.code)) return 'transport'
  if (SERVER_CODES.has(error.code) || error.status >= 500) return 'server'
  return 'business'
}
