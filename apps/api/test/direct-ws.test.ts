import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

import { buildApp, type BuiltApp } from '../src/app.js'

const apps: BuiltApp[] = []
let dir = ''

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
}))

async function harness(): Promise<{ built: BuiltApp; port: number }> {
  dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-ws-'))
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      modelApiKey: 'test',
      appPublicOrigin: 'https://zing.atelier.test:8888',
      previewPublicOrigin: 'https://page.atelier.test:8889',
      execUrl: 'http://127.0.0.1:1',
    },
    logger: false,
  })
  await built.app.listen({ port: 0, host: '127.0.0.1' })
  const address = built.app.server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  apps.push(built)
  return { built, port }
}

function cookieOf(header: string | string[] | undefined): string {
  const line = Array.isArray(header) ? header[0] : header
  return (line ?? '').split(';')[0] ?? ''
}

async function setup(): Promise<{ built: BuiltApp; port: number; cookie: string; task: string }> {
  const { built, port } = await harness()
  const signup = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { 'x-zing-source': 'lan' }, payload: { username: `ws-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, password: 'password-123' } })
  expect(signup.statusCode, signup.body).toBe(201)
  const cookie = cookieOf(signup.headers['set-cookie'])
  const task = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie, 'x-zing-source': 'lan' }, payload: { prompt: 'hi' } })
  return { built, port, cookie, task: task.json().task.id }
}

function open(port: number, pathname: string, headers: Record<string, string>): Promise<{ status?: number; close?: number }> {
  return new Promise((resolve) => {
    const sock = new WebSocket(`ws://127.0.0.1:${port}${pathname}`, { headers })
    const finish = (value: { status?: number; close?: number }): void => {
      clearTimeout(timer)
      sock.terminate()
      resolve(value)
    }
    const timer = setTimeout(() => finish({ close: -1 }), 4000)
    sock.on('unexpected-response', (_req, res) => {
      let body = ''
      res.on('data', (chunk) => { body += String(chunk) })
      res.on('end', () => finish({ status: res.statusCode, body } as never))
    })
    sock.on('open', () => undefined)
    sock.on('close', (code) => finish({ close: code }))
    sock.on('error', () => undefined)
  })
}

beforeEach(() => { dir = '' })

afterEach(async () => {
  for (const built of apps.splice(0)) {
    built.app.server.closeAllConnections()
    await Promise.race([built.app.close().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 1500))])
  }
  if (dir !== '') await rm(dir, { recursive: true, force: true }).catch(() => undefined)
})

describe('websocket lanes', () => {
  it('refuses ?ticket= with a viewer session cookie but no lane marker', async () => {
    const { port, cookie, task } = await setup()
    const res = await open(port, `/api/tasks/${task}/browser/screen?ticket=x`, { cookie, origin: 'https://page.atelier.test:8889' })
    expect(res.status === 400 || res.close === 1008, JSON.stringify(res)).toBe(true)
  })

  it('refuses a forged ticket on the lane instead of falling back to the cookie', async () => {
    const { port, cookie, task } = await setup()
    const res = await open(port, `/api/tasks/${task}/browser/input?ticket=garbage`, { cookie, origin: 'https://page.atelier.test:8889', 'x-zing-lane': 'direct' })
    expect(res.status, JSON.stringify(res)).toBe(401)
  })

  it('accepts a valid ticket on the lane from an app origin only', async () => {
    const { built, port, cookie, task } = await setup()
    const minted = await built.app.inject({ method: 'POST', url: '/api/direct/ticket', headers: { cookie, 'x-zing-source': 'lan' }, payload: { taskId: task } })
    const ticket = encodeURIComponent(minted.json().ticket)
    const fromPreview = await open(port, `/api/tasks/${task}/browser/screen?ticket=${ticket}`, { origin: 'https://page.atelier.test:8889', 'x-zing-lane': 'direct' })
    expect(fromPreview.status === 400 || fromPreview.close === 1008, JSON.stringify(fromPreview)).toBe(true)
    const fromApp = await open(port, `/api/tasks/${task}/browser/screen?ticket=${ticket}`, { origin: 'https://zing.atelier.test:8888', 'x-zing-lane': 'direct' })
    expect(fromApp.status, JSON.stringify(fromApp)).toBeUndefined()
    expect(fromApp.close === 1008).toBe(false)
  })
})
