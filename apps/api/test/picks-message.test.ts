import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks }: { hooks: { signal: AbortSignal; setWaiting(): void } }) => {
    if (!hooks.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 60))
    hooks.setWaiting()
    return { status: 'waiting_user', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  while (closers.length) await closers.pop()?.()
})

function cookieOf(header: string | string[] | undefined): string {
  return (Array.isArray(header) ? header : [header ?? '']).map((line) => line.split(';')[0] ?? '').filter(Boolean).join('; ')
}

describe('picked elements in messages', () => {
  it('stores the machine block and echoes it on the event stream', { timeout: 30_000 }, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-picks-'))
    const passwordFile = path.join(dir, 'admin-password')
    await writeFile(passwordFile, 'admin-password-1')
    const built: BuiltApp = await buildApp({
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
    closers.push(async () => {
      await built.app.close().catch(() => undefined)
      await rm(dir, { recursive: true, force: true })
    })
    const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
    const cookie = cookieOf(login.headers['set-cookie'])
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: '改一下' } })
    const taskId = created.json<{ task: { id: string } }>().task.id

    const block = '<zing-picks>\n选中的元素（运行时 DOM，元素可能是脚本生成的）：\n- 页面：/index.html\n  选择器：button.buy\n  元素：<button class="buy">\n  文字：买\n</zing-picks>'
    const message = await built.app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/messages`,
      headers: { cookie },
      payload: { text: `把这个按钮改成蓝色\n\n${block}` },
    })
    expect(message.statusCode).toBe(202)

    const history = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/events/history`, headers: { cookie } })
    const events = history.json<{ events: { kind: string; payload: { text?: string } }[] }>().events
    const sent = events.filter((event) => event.kind === 'message.user').at(-1)?.payload.text ?? ''
    expect(sent).toContain('把这个按钮改成蓝色')
    expect(sent).toContain('选择器：button.buy')
    // A runner may have opened the assistant row before its text arrives.
    const stored = (): string => built.db.messages(taskId).map((row) => row.text).join('\n')
    const deadline = Date.now() + 15_000
    while (!stored().includes('<zing-picks>') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
    expect(stored()).toContain('<zing-picks>')
  })
})
