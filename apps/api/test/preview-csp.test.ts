import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { previewOrigin } from '../src/preview-origin.js'

const root = path.resolve(import.meta.dirname, '../../..')
const script = path.join(root, 'scripts/preview-sources.sh')
const sources = JSON.parse(readFileSync(path.join(root, 'deploy/preview-sources.json'), 'utf8')) as {
  parents: { parent: string; preview: string; public?: boolean }[]
  patterns: { host: string; preview: string; public?: boolean }[]
}

const local = sources.parents.filter((entry) => entry.public !== true)
const remote = sources.parents.filter((entry) => entry.public === true)
const publicEntry = remote[0]!
if (!publicEntry) throw new Error('no public entry')
const previewOf = (entries: typeof sources.parents): Sources =>
  ({ parents: entries.map((entry) => ({ parent: new URL(entry.parent), preview: entry.preview, public: entry.public })), patterns: [] })
type Sources = Parameters<typeof previewOrigin>[2]

function generated(mode: string, publicEnabled: boolean): string {
  return execFileSync('bash', [script, mode], {
    env: { ...process.env, PUBLIC_ENABLED: publicEnabled ? '1' : '0', DIRECT_PREVIEW_HOST: 'lan.page.atelier.test' },
    encoding: 'utf8',
  }).trim()
}

const tokens = (value: string): string[] => value.split(/\s+/).filter(Boolean)
const hostOf = (origin: string): string => new URL(origin).host

describe('preview CSP in public mode', () => {
  it('the shell lookup keeps the two ports apart', () => {
    const output = (host: string) => execFileSync('bash', [script, 'preview', 'https', host], {
      env: { ...process.env, PUBLIC_ENABLED: '1' }, encoding: 'utf8',
    }).trim()
    expect(output(new URL(publicEntry.parent).host)).toBe(new URL(publicEntry.preview).origin)
    expect(output(new URL(publicEntry.parent).host)).not.toBe(new URL(publicEntry.parent).origin)
  })

  it('frames every preview origin the links can use', () => {
    const frameSrc = tokens(generated('frame-src', true))
    expect(frameSrc).toContain("'self'")
    for (const { parent } of sources.parents) {
      const preview = previewOrigin(new URL(parent).protocol.slice(0, -1), new URL(parent).host, previewOf(sources.parents))
      expect(preview, parent).toBeDefined()
      expect(frameSrc, parent).toContain(new URL(preview!).origin)
    }
    expect(frameSrc).toContain('https://lan.page.atelier.test')
  })

  it('lets every app entry frame a preview, lan direct names included', () => {
    const ancestors = tokens(generated('frame-ancestors', true))
    for (const { parent } of sources.parents) expect(ancestors, parent).toContain(new URL(parent).origin)
    expect(ancestors).toContain('https://lan.zing.atelier.test')
  })
})

describe('preview CSP in local-only mode', () => {
  it('names no public host and only the LAN preview origins', () => {
    const csp = generated('csp', false)
    const frameSrc = tokens(generated('frame-src', false))
    expect(frameSrc).toContain("'self'")
    // The CSP carries exactly the frame-src list, nothing public in it.
    const directive = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('frame-src '))
    expect(directive).toBe(`frame-src ${frameSrc.join(' ')}`)
    const foreign = frameSrc.filter((value) => value.startsWith('http'))
    const localHosts = new Set(local.map((entry) => hostOf(entry.preview)))
    for (const origin of foreign) expect(localHosts, origin).toContain(hostOf(origin))
    for (const entry of remote) expect(foreign.join(' '), entry.parent).not.toContain(hostOf(entry.preview))
    expect(foreign).not.toContain('https://lan.page.atelier.test')
    expect(frameSrc.filter((value) => !value.startsWith('http') && value !== "'self'")).toEqual([])
  })

  it('drops public and direct ancestors', () => {
    const ancestors = tokens(generated('frame-ancestors', false))
    for (const { parent } of local) expect(ancestors, parent).toContain(new URL(parent).origin)
    for (const entry of remote) expect(ancestors, entry.parent).not.toContain(hostOf(entry.parent))
    expect(ancestors).not.toContain('https://lan.zing.atelier.test')
  })
})

describe('preview CSP script policy', () => {
  it('stays tight and lets page images in from blobs', () => {
    const csp = generated('csp', false)
    const scriptSrc = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('script-src '))
    expect(scriptSrc).toBeDefined()
    expect(scriptSrc).not.toContain('unsafe-eval')
    expect(scriptSrc).not.toMatch(/\s\*(?:\s|$)/)
    expect(csp.split(';').map((part) => part.trim())).toContain("img-src 'self' blob: data:")
    expect(csp.split(';').map((part) => part.trim())).toContain("media-src 'self' blob:")
    expect(csp.split(';').map((part) => part.trim())).toContain("style-src 'self' 'unsafe-inline'")
  })
})

describe('previewOrigin', () => {
  it('switches public names to the page preview name', () => {
    for (const entry of remote) {
      const url = new URL(entry.parent)
      expect(previewOrigin(url.protocol.slice(0, -1), url.host, previewOf(sources.parents)), entry.parent).toBe(new URL(entry.preview).origin)
    }
  })

  it('keeps plain entries on their own host and preview port', () => {
    for (const entry of local) {
      const url = new URL(entry.parent)
      expect(previewOrigin(url.protocol.slice(0, -1), url.host, previewOf(sources.parents)), entry.parent).toBe(new URL(entry.preview).origin)
    }
  })

  it('drops public entries in local-only mode but keeps the LAN ones', () => {
    for (const entry of remote) {
      const url = new URL(entry.parent)
      expect(previewOrigin(url.protocol.slice(0, -1), url.host, previewOf(sources.parents), false), entry.parent).toBeUndefined()
    }
    for (const entry of local) {
      const url = new URL(entry.parent)
      expect(previewOrigin(url.protocol.slice(0, -1), url.host, previewOf(sources.parents), false), entry.parent).toBe(new URL(entry.preview).origin)
    }
  })

  it('leaves unknown hosts to the caller fallback', () => {
    expect(previewOrigin('https', 'box.example.net')).toBeUndefined()
  })
})
