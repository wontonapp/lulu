import { classifyError } from './api'

/** Transport hiccups and server 5xx are worth retrying; bugs and 4xx are not. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= 3) return false
  const kind = classifyError(error)
  return kind === 'transport' || kind === 'server'
}
