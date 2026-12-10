// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { verifyLedger } from '../src/features/pets/verify'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ledger verification availability', () => {
  it('marks an insecure context as unavailable, not as a mismatch', async () => {
    vi.stubGlobal('crypto', {})
    vi.stubGlobal('isSecureContext', false)
    const result = await verifyLedger([], '', true)
    expect(result.status).toBe('unavailable')
    expect(result.reason).toContain('https')
  })

  it('marks a secure browser without subtle as unavailable too', async () => {
    vi.stubGlobal('crypto', {})
    vi.stubGlobal('isSecureContext', true)
    const result = await verifyLedger([], '', true)
    expect(result.status).toBe('unavailable')
    expect(result.reason).not.toContain('https')
  })

  it('marks an unsupported Ed25519 import as unavailable', async () => {
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('crypto', {
      subtle: {
        importKey: async () => {
          throw new DOMException('unsupported', 'NotSupportedError')
        },
      },
    })
    const result = await verifyLedger([], 'AA==', true)
    expect(result.status).toBe('unavailable')
  })

  it('does not blame the browser for a broken public key', async () => {
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('crypto', {
      subtle: {
        importKey: async () => {
          throw new DOMException('bad key', 'DataError')
        },
      },
    })
    const result = await verifyLedger([], 'AA==', true)
    expect(result.status).toBe('invalid')
    expect(result.reason).toBe('公钥格式不对')
  })
})
