import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const closers: (() => Promise<void>)[] = []
const apps: BuiltApp[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-api-templates-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: passwordFile,
      modelApiKey: 'test',
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: 'admin', password: 'admin-password-1' },
  })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  return { built, cookie }
}

beforeEach(() => {
  apps.length = 0
  closers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('builtin templates', () => {
  it('covers the common first-week office jobs with usable cards', async () => {
    const { built, cookie } = await harness()
    const response = await built.app.inject({ method: 'GET', url: '/api/templates', headers: { cookie } })
    expect(response.statusCode).toBe(200)
    const templates = response.json().templates as { id: string; title: string; icon: string; prompt: string; slot?: string }[]

    const notice = templates.find((template) => template.id === 'builtin-notice')
    expect(notice).toMatchObject({ title: '写通知', icon: 'megaphone', builtin: true, public: true })
    expect(notice?.prompt).toContain('全员通知')

    const email = templates.find((template) => template.id === 'builtin-email')
    expect(email).toMatchObject({ title: '写邮件', icon: 'mail' })
    expect(email?.prompt).toContain('收件人')

    const translate = templates.find((template) => template.id === 'builtin-translate')
    expect(translate).toMatchObject({ title: '翻译文件', icon: 'languages' })
    expect(translate?.prompt).toContain('翻成中文')
    expect(translate?.slot).toContain('要翻译的文件')

    for (const id of ['builtin-notice', 'builtin-email', 'builtin-research', 'builtin-data-charts', 'builtin-excel', 'builtin-webpage', 'builtin-ppt', 'builtin-translate', 'builtin-pdf', 'builtin-vector-db', 'builtin-loan', 'builtin-news', 'builtin-reconcile']) {
      expect(templates.find((template) => template.id === id), id).toBeDefined()
    }
    for (const id of ['builtin-excel', 'builtin-translate', 'builtin-pdf', 'builtin-reconcile']) {
      expect(templates.find((template) => template.id === id)?.slot).toBeTruthy()
    }
    for (const id of ['builtin-ppt', 'builtin-pdf']) {
      expect((templates.find((template) => template.id === id)?.prompt ?? '').length).toBeGreaterThan(30)
    }
  })
})
