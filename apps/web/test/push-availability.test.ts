// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { enablePush } from '../src/features/notifications/push'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('push availability', () => {
  it('does not blame https on a secure browser without push support', async () => {
    vi.stubGlobal('isSecureContext', true)
    const error = await enablePush('a2V5').catch((failure: Error) => failure)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).not.toContain('https')
  })

  it('blames https only when the context is insecure', async () => {
    vi.stubGlobal('isSecureContext', false)
    const error = await enablePush('a2V5').catch((failure: Error) => failure)
    expect((error as Error).message).toContain('https')
  })
})
