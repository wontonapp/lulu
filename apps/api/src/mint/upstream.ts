import { HttpError } from '../tasks.js'

/**
 * Platform-model failures are never the user's fault: a timeout is 504 and
 * anything else from the gateway is 502, not `invalid_input`.
 */
export function throwUpstream(error: unknown, what: string): never {
  if (error instanceof HttpError) throw error
  const message = error instanceof Error ? error.message : String(error)
  if (/abort|timeout|timed out/i.test(`${error instanceof Error ? error.name : ''} ${message}`)) {
    throw new HttpError(504, 'upstream_timeout', `${what}：模型太久了`)
  }
  throw new HttpError(502, 'model_unavailable', `${what}：${message}`)
}
