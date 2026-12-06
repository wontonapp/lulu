import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { PREVIEW_CDN, previewCsp } from '../../../deploy/preview-cdn.mjs'

const root = path.resolve(import.meta.dirname, '../../..')
const SECRET = 'gate-contract-secret-0123456789'
const now = () => Math.floor(Date.now() / 1000)
const encode = (origins: string[]): string => (origins.length ? Buffer.from(JSON.stringify(origins)).toString('base64url') : '')
const grant = (task: string, exp: number, user = 'u1', origins: string[] = []): string =>
  `${exp}.${createHmac('sha256', SECRET).update(`grant\n${task}\n${user}\n${exp}\n${encode(origins)}`).digest('base64url')}.${user}${origins.length ? `.${encode(origins)}` : ''}`

describe('preview CSP', () => {
  it('is a sandbox without same-origin and only lists the CDN allowlist', () => {
    const csp = previewCsp(['http://app.local'])
    expect(csp).toMatch(/^sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads/)
    expect(csp).not.toContain('allow-same-origin')
    for (const origin of PREVIEW_CDN) {
      expect(csp).toContain(origin)
    }
    expect(PREVIEW_CDN).toEqual([
      'https://cdnjs.cloudflare.com',
      'https://cdn.jsdelivr.net',
      'https://unpkg.com',
      'https://fonts.googleapis.com',
      'https://fonts.gstatic.com',
    ])
    expect(csp).toContain("connect-src 'self'")
    expect(csp).toContain('base-uri \'none\'')
  })

  it('opens only the granted connect origins', () => {
    const csp = previewCsp(['http://app.local'], ['https://api.example.com'])
    expect(csp).toContain("connect-src 'self' https://api.example.com")
  })
})

describe('preview gate grants', () => {
  let child: ReturnType<typeof spawn>
  let port = 0
  let dir = ''

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'gate-contract-'))
    await mkdir(path.join(dir, 'task-1', 'public'), { recursive: true })
    await writeFile(path.join(dir, 'task-1', 'public', 'index.html'), '<html><head></head><body>ok</body></html>')
    await writeFile(path.join(dir, 'map.json'), '{}')
    child = spawn(process.execPath, [path.join(root, 'deploy/preview-gate.mjs')], {
      env: {
        ...process.env,
        GATE_HOSTS: '127.0.0.1',
        GATE_PORT: '0',
        GATE_PUBLIC_PORT: '0',
        GATE_PUBLIC_HOST: '127.0.0.1',
        GATE_PATH_HOSTS: '127.0.0.1',
        GATE_FRAME_ANCESTORS: 'http://app.local',
        ARTIFACT_ROOT: dir,
        PREVIEW_MAP: path.join(dir, 'map.json'),
        PREVIEW_SECRET: SECRET,
        PREVIEW_TTL: '3600',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    port = await new Promise<number>((resolve, reject) => {
      let buf = ''
      child.stdout!.on('data', (chunk) => {
        buf += chunk
        const match = /listening on 127\.0\.0\.1:(\d+)/.exec(buf)
        if (match) resolve(Number(match[1]))
      })
      setTimeout(() => reject(new Error('gate did not start')), 10_000)
    })
  }, 20_000)

  afterAll(async () => {
    child?.kill()
    await rm(dir, { recursive: true, force: true })
  })

  const call = (url: string, method = 'GET') =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { host: '127.0.0.1' } }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString() }))
      })
      req.on('error', reject)
      req.end()
    })

  it('serves a valid grant with the sandbox CSP and no cookie', async () => {
    const res = await call(`/p/task-1/${grant('task-1', now() + 60)}/index.html`)
    expect(res.status).toBe(200)
    expect(res.headers['set-cookie']).toBeUndefined()
    expect(String(res.headers['content-security-policy'])).toMatch(/^sandbox /)
    expect(String(res.headers['content-security-policy'])).not.toContain('allow-same-origin')
    expect(res.body).toContain('localStorage')
  })

  it('keeps assets on framing headers only', async () => {
    const res = await call(`/p/task-1/${grant('task-1', now() + 60)}/index.html`, 'GET')
    expect(String(res.headers['content-security-policy'])).toContain('frame-ancestors http://app.local')
  })

  it('refuses expired, other-task and other-viewer grants', async () => {
    expect((await call(`/p/task-1/${grant('task-1', now() - 5)}/index.html`)).status).toBe(403)
    expect((await call(`/p/task-2/${grant('task-1', now() + 60)}/index.html`)).status).toBe(403)
    expect((await call(`/p/task-1/${grant('task-1', now() + 60, 'u1').replace(/\.u1$/, '.u2')}/index.html`)).status).toBe(403)
  })

  it('refuses a grant whose origins were swapped', async () => {
    const signed = grant('task-1', now() + 60, 'u1', ['https://a.example'])
    const swapped = signed.replace(/\.([^.]+)$/, `.${encode(['https://b.example'])}`)
    expect((await call(`/p/task-1/${swapped}/index.html`)).status).toBe(403)
  })

  it('puts granted origins into connect-src', async () => {
    const res = await call(`/p/task-1/${grant('task-1', now() + 60, 'u1', ['https://api.example.com'])}/index.html`)
    expect(String(res.headers['content-security-policy'])).toContain("connect-src 'self' https://api.example.com")
  })
})
