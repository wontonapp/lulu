import { isApiError } from './api'

/** Only transport hiccups are worth retrying; bugs and 4xx fail at once. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false
  return isApiError(error) && (error.code === 'network' || error.code === 'api_down')
}
