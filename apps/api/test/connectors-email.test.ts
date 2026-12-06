import { createServer, type Server, type Socket } from 'node:net'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const closers: (() => Promise<void>)[] = []
const servers: Server[] = []

const BODY = 'From: sender@example.test\r\nSubject: 问候\r\nDate: Thu, 4 Dec 2026 10:00:00 +0000\r\n\r\n你好，这是一封信。\r\n'

async function fakeImap(): Promise<{ port: number; commands: string[] }> {
  const commands: string[] = []
  const server = createServer((socket: Socket) => {
    socket.write('* OK fake imap\r\n')
    let buffer = ''
    let pendingLiteral: { size: number; rest: (text: string) => void } | null = null
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      if (pendingLiteral) {
        const needed = pendingLiteral.size - (pendingLiteral as unknown as { got: number }).got
        const got = Math.min(needed, Buffer.byteLength(buffer, 'utf8'))
        ;(pendingLiteral as unknown as { got: number }).got += got
        buffer = Buffer.from(buffer).subarray(got).toString('utf8')
        if ((pendingLiteral as unknown as { got: number }).got >= pendingLiteral.size) {
          const done = pendingLiteral
          pendingLiteral = null
          done.rest(buffer)
          buffer = ''
        }
        return
      }
      for (;;) {
        const index = buffer.indexOf('\r\n')
        if (index < 0) break
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        commands.push(line)
        const tag = line.split(' ')[0] ?? 'A'
        const upper = line.toUpperCase()
        if (upper.includes(' LOGIN ')) socket.write(`${tag} OK logged in\r\n`)
        else if (upper.includes(' LIST ')) {
          socket.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n')
          socket.write('* LIST (\\HasNoChildren) "/" "Archive"\r\n')
          socket.write(`${tag} OK done\r\n`)
        } else if (upper.includes(' SELECT ')) {
          socket.write('* 1 EXISTS\r\n')
          socket.write(`${tag} OK [READ-WRITE] selected\r\n`)
        } else if (upper.includes('UID SEARCH ALL')) {
          socket.write('* SEARCH 10\r\n')
          socket.write(`${tag} OK done\r\n`)
        } else if (upper.includes('HEADER.FIELDS')) {
          socket.write('* 1 FETCH (UID 10 {71}\r\n')
          socket.write('From: sender@example.test\r\nSubject: 问候\r\nDate: Thu, 4 Dec 2026 10:00:00 +0000\r\n)\r\n')
          socket.write(`${tag} OK done\r\n`)
        } else if (upper.includes('BODY.PEEK[]')) {
          socket.write(`* 1 FETCH (UID 10 {${Buffer.byteLength(BODY)}}\r\n`)
          socket.write(BODY)
          socket.write(')\r\n')
          socket.write(`${tag} OK done\r\n`)
        } else if (upper.includes('LOGOUT')) {
          socket.write('* BYE\r\n')
          socket.end(`${tag} OK bye\r\n`)
        } else {
          socket.write(`${tag} OK done\r\n`)
        }
      }
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return { port: typeof address === 'object' && address ? address.port : 0, commands }
}

async function fakeSmtp(): Promise<{ port: number; messages: string[] }> {
  const messages: string[] = []
  const server = createServer((socket: Socket) => {
    socket.write('220 fake smtp\r\n')
    let buffer = ''
    let data = ''
    let inData = false
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      for (;;) {
        const index = buffer.indexOf('\r\n')
        if (index < 0) break
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        if (inData) {
          if (line === '.') {
            inData = false
            messages.push(data)
            data = ''
            socket.write('250 queued\r\n')
          } else data += `${line}\r\n`
          continue
        }
        if (line.startsWith('EHLO')) socket.write('250-fake\r\n250 AUTH PLAIN\r\n')
        else if (line.startsWith('AUTH')) socket.write('235 ok\r\n')
        else if (line.startsWith('DATA')) {
          inData = true
          socket.write('354 go\r\n')
        } else if (line.startsWith('QUIT')) {
          socket.write('221 bye\r\n')
          socket.end()
        } else socket.write('250 ok\r\n')
      }
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return { port: typeof address === 'object' && address ? address.port : 0, messages }
}

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-mail-'))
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
      execUrl: 'http://127.0.0.1:1',
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { built, cookie, userId: (me.json() as { user: { id: string } }).user.id }
}

beforeEach(() => {
  closers.length = 0
  servers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
  for (const server of servers.splice(0)) {
    ;(server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

describe('email connector', () => {
  it('lists, reads and sends through IMAP/SMTP with the auth code kept back', async () => {
    const imap = await fakeImap()
    const smtp = await fakeSmtp()
    const { built, cookie, userId } = await harness()
    const fields = {
      email: 'owner@example.test',
      username: 'owner@example.test',
      authCode: 'authcode-1234',
      imapHost: '127.0.0.1',
      imapPort: String(imap.port),
      smtpHost: '127.0.0.1',
      smtpPort: String(smtp.port),
      secure: '0',
    }
    const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { catalogId: 'email', fields } })
    expect(preview.statusCode, preview.body).toBe(200)
    const previewBody = preview.json() as { previewId: string; tools: { name: string }[] }
    expect(previewBody.tools.map((tool) => tool.name)).toContain('mail.send')
    const installed = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: previewBody.previewId } })
    expect(installed.statusCode, installed.body).toBe(201)
    const id = (installed.json() as { id: string }).id

    const listed = await built.connectors.callTool(userId, id, 'task-1', 'mail.list', { mailbox: 'INBOX', limit: 5 })
    expect(JSON.stringify(listed)).toContain('sender@example.test')
    const read = await built.connectors.callTool(userId, id, 'task-1', 'mail.read', { mailbox: 'INBOX', uid: 10 })
    expect(JSON.stringify(read)).toContain('你好，这是一封信')
    await built.connectors.callTool(userId, id, 'task-1', 'mail.send', { to: 'to@example.test', subject: '回信', text: '收到' })
    expect(smtp.messages).toHaveLength(1)
    expect(smtp.messages[0]).toContain('Subject: =?UTF-8?B?')

    const row = await built.app.inject({ method: 'GET', url: '/api/connectors', headers: { cookie } })
    expect((row.json() as { connectors: { catalogId: string | null; hint: string }[] }).connectors.find((item) => item.catalogId === 'email')?.hint).toBe('••••1234')
  })

  it('rejects a bad auth code as token_invalid', async () => {
    const imap = await fakeImap()
    const smtp = await fakeSmtp()
    const { built, cookie } = await harness()
    const original = await new Promise<void>((resolve) => {
      // A second listener that always fails LOGIN.
      const server = createServer((socket) => {
        socket.write('* OK no\r\n')
        socket.on('data', () => socket.write('A1 NO [AUTHENTICATIONFAILED] bad\r\n'))
      })
      servers.push(server)
      server.listen(0, '127.0.0.1', () => {
        imap.port = (server.address() as { port: number }).port
        resolve()
      })
    })
    await original
    const fields = {
      email: 'owner@example.test',
      authCode: 'bad',
      imapHost: '127.0.0.1',
      imapPort: String(imap.port),
      smtpHost: '127.0.0.1',
      smtpPort: String(smtp.port),
      secure: '0',
    }
    const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { catalogId: 'email', fields } })
    expect(preview.statusCode).toBe(422)
    expect((preview.json() as { error: { category: string } }).error.category).toBe('token_invalid')
  })
})
