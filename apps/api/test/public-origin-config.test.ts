import { describe, expect, it } from 'vitest'

import { loadConfig } from '../src/config.js'

const base = { NODE_ENV: 'test', DATA_DIR: '/tmp/r79-public-config', PREVIEW_PUBLIC_ORIGIN: 'https://preview.example.com' }

describe('public origin config', () => {
  it('stays empty when unset instead of falling back to the preview origin', () => {
    const config = loadConfig(base)
    expect(config.appPublicOrigin).toBe('')
    expect(config.appOrigins).not.toContain('https://preview.example.com')
  })

  it('uses the configured app origin and keeps it out of the preview', () => {
    const config = loadConfig({ ...base, APP_PUBLIC_ORIGIN: 'https://app.example.com/' })
    expect(config.appPublicOrigin).toBe('https://app.example.com')
    expect(config.appOrigins).toContain('https://app.example.com')
    expect(config.previewPublicOrigin).toBe('https://preview.example.com')
  })
})
