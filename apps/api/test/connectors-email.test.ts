import { createServer, type Server, type Socket } from 'node:net'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { ImapClient } from '../src/connectors/email.js'

// The fake servers present a self-signed certificate.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

// Local servers listen on loopback, which the connector rejects by design.
vi.mock('../src/fetch-target.js', () => ({
  resolveFetchTarget: async (url: URL) => ({ url, addresses: [{ address: '127.0.0.1', family: 4 }] }),
  fetchErrorCategory: () => 'tool_failed',
}))

const cert = await readFile(path.join(import.meta.dirname, 'fixtures', 'localhost-cert.pem'))
const key = await readFile(path.join(import.meta.dirname, 'fixtures', 'localhost-key.pem'))

const BODY = 'From: sender@example.test\r\nSubject: 问候\r\nDate: Thu, 4 Dec 2026 10:00:00 +0000\r\n\r\n你好，这是一封信。\r\n'
const HEADER = 'From: sender@example.test\r\nSubject: 问候\r\nDate: Thu, 4 Dec 2026 10:00:00 +0000\r\n'

const closers: (() => Promise<void>)[] = []
const servers: Server[] = []

/** Upgrade one accepted socket; later writes and reads go through the TLS side. */
function upgrade(plain: Socket, next: (secure: tls.TLSSocket) => void, pair: { key: Buffer; cert: Buffer } = { key, cert }): void {
  const secure = new tls.TLSSocket(plain, { isServer: true, ...pair })
  plain.removeAllListeners('data')
  secure.on('error', () => undefined)
  next(secure)
}

async function listen(server: Server): Promise<number> {
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return typeof address === 'object' && address ? address.port : 0
}

async function fakeImap(options: { failLogin?: boolean; pair?: { key: Buffer; cert: Buffer } } = {}): Promise<{ port: number; commands: string[] }> {
  const commands: string[] = []
  const server = createServer((plain) => {
    let conn: Socket | tls.TLSSocket = plain
    plain.write('* OK fake imap\r\n')
    plain.on('error', () => undefined)
    let buffer = ''
    let literal: { size: number; got: number } | null = null
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8')
      if (literal) {
        literal.got += Math.min(literal.size - literal.got, Buffer.byteLength(buffer, 'utf8'))
        buffer = ''
        if (literal.got >= literal.size) literal = null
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
        if (upper.includes(' CAPABILITY')) {
          conn.write('* CAPABILITY IMAP4rev1 STARTTLS\r\n')
          conn.write(`${tag} OK done\r\n`)
        } else if (upper.includes(' STARTTLS')) {
          conn.write(`${tag} OK begin TLS\r\n`)
          upgrade(plain, (secure) => {
            conn = secure
            secure.on('data', onData)
          }, options.pair)
        } else if (upper.includes(' LOGIN ') || upper.includes(' AUTHENTICATE ')) {
          if (options.failLogin) conn.write(`${tag} NO [AUTHENTICATIONFAILED] bad auth code\r\n`)
          else conn.write(`${tag} OK logged in\r\n`)
        } else if (upper.includes(' LIST ')) {
          conn.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n')
          conn.write('* LIST (\\HasNoChildren) "/" "Archive"\r\n')
          conn.write(`${tag} OK done\r\n`)
        } else if (upper.includes(' SELECT ')) {
          conn.write('* 1 EXISTS\r\n')
          conn.write(`${tag} OK [READ-WRITE] selected\r\n`)
        } else if (upper.includes('HEADER.FIELDS')) {
          conn.write(`* 1 FETCH (UID 10 BODY[HEADER.FIELDS (FROM TO SUBJECT DATE)] {${Buffer.byteLength(HEADER)}}\r\n`)
          conn.write(HEADER)
          conn.write(')\r\n')
          conn.write(`${tag} OK done\r\n`)
        } else if (upper.includes('BODY.PEEK[]')) {
          conn.write(`* 1 FETCH (UID 10 BODY[] {${Buffer.byteLength(BODY)}}\r\n`)
          conn.write(BODY)
          conn.write(')\r\n')
          conn.write(`${tag} OK done\r\n`)
        } else if (upper.includes('LOGOUT')) {
          conn.write('* BYE\r\n')
          conn.end(`${tag} OK bye\r\n`)
        } else {
          conn.write(`${tag} OK done\r\n`)
        }
      }
    }
    plain.on('data', onData)
  })
  return { port: await listen(server), commands }
}

async function fakeSmtp(fixedPort = 0): Promise<{ port: number; messages: string[] }> {
  const messages: string[] = []
  const server = createServer((plain) => {
    let conn: Socket | tls.TLSSocket = plain
    plain.write('220 fake smtp\r\n')
    plain.on('error', () => undefined)
    let buffer = ''
    let data = ''
    let inData = false
    const onData = (chunk: Buffer): void => {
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
            conn.write('250 queued\r\n')
          } else data += `${line}\r\n`
          continue
        }
        if (line.startsWith('EHLO')) conn.write('250-fake\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n')
        else if (line === 'STARTTLS') {
          conn.write('220 ready\r\n')
          upgrade(plain, (secure) => {
            conn = secure
            secure.on('data', onData)
          })
        } else if (line.startsWith('AUTH')) conn.write('235 ok\r\n')
        else if (line.startsWith('DATA')) {
          inData = true
          conn.write('354 go\r\n')
        } else if (line.startsWith('QUIT')) {
          conn.write('221 bye\r\n')
          conn.end()
        } else conn.write('250 ok\r\n')
      }
    }
    plain.on('data', onData)
  })
  await new Promise<void>((resolve) => server.listen(fixedPort, '127.0.0.1', resolve))
  servers.push(server)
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
  it('lists, reads and sends over STARTTLS with the auth code kept back', async () => {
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
    expect(imap.commands.some((line) => line.includes('STARTTLS'))).toBe(true)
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
  }, 30_000)

  it('fills the mail servers for a known provider when only regular fields are sent', async () => {
    const { built, cookie } = await harness()
    const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { catalogId: 'email', fields: { email: 'owner@qq.com', authCode: 'authcode-1234' } } })
    expect(preview.body).not.toContain('还差')
  }, 30_000)

  it('rejects a bad auth code as token_invalid', async () => {
    const imap = await fakeImap({ failLogin: true })
    const { built, cookie } = await harness()
    const fields = {
      email: 'owner@example.test',
      authCode: 'bad',
      imapHost: '127.0.0.1',
      imapPort: String(imap.port),
      smtpHost: '127.0.0.1',
      smtpPort: '25',
      secure: '0',
    }
    const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { catalogId: 'email', fields } })
    expect(preview.statusCode).toBe(422)
    expect((preview.json() as { error: { category: string } }).error.category).toBe('token_invalid')
  }, 30_000)
})

describe('mail TLS identity', () => {
  it('verifies the certificate against the name, and against the IP for a literal', async () => {
    const ca = await readFile(path.join(import.meta.dirname, 'fixtures', 'mail-ca.pem'))
    const pair = {
      key: await readFile(path.join(import.meta.dirname, 'fixtures', 'mail-key.pem')),
      cert: await readFile(path.join(import.meta.dirname, 'fixtures', 'mail-cert.pem')),
    }
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    try {
      for (const host of ['localhost', '127.0.0.1']) {
        const imap = await fakeImap({ pair })
        const client = await ImapClient.open(
          { email: 'owner@example.test', username: 'owner@example.test', authCode: 'x', imapHost: host, imapPort: imap.port, smtpHost: host, smtpPort: 25, secure: false },
          { ca },
        )
        await expect(client.listMailboxes()).resolves.toContain('INBOX')
        client.close()
      }
    } finally {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    }
  }, 30_000)
})

describe('mail provider defaults', () => {
  it('puts the provider preset above a stale directory port', async () => {
    const { mailValues } = await import('../src/connectors/service.js')
    const { CATALOG } = await import('../src/connectors/catalog.js')
    const fields = CATALOG.find((entry) => entry.id === 'email')!.fields
    expect(mailValues(fields, { email: 'a@outlook.com', authCode: 'x', smtpPort: '465' }, true)).toMatchObject({
      imapHost: 'outlook.office365.com',
      imapPort: '993',
      smtpHost: 'smtp.office365.com',
      smtpPort: '587',
      secure: '1',
    })
    expect(mailValues(fields, { email: 'a@example.test', authCode: 'x', imapHost: 'imap.mine.test' }, true)).toMatchObject({
      imapHost: 'imap.mine.test',
      smtpHost: '',
    })
  })

  it('sends over STARTTLS on port 587 with secure on', async () => {
    const smtp = await fakeSmtp()
    const { sendMail } = await import('../src/connectors/email.js')
    await sendMail({
      email: 'owner@example.test',
      username: 'owner@example.test',
      authCode: 'x',
      imapHost: 'imap.example.test',
      imapPort: 993,
      smtpHost: '127.0.0.1',
      smtpPort: smtp.port,
      secure: true,
    }, { to: 'to@example.test', subject: '587 发信', text: '收到' })
    expect(smtp.messages).toHaveLength(1)
  })
})
