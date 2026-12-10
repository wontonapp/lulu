import { readFile } from 'node:fs/promises'
import net from 'node:net'
import tls from 'node:tls'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import nodemailer from 'nodemailer'
import { sendMail } from '../src/connectors/email.js'

vi.mock('../src/fetch-target.js', () => ({
  resolveFetchTarget: async (url: URL) => ({ url, addresses: [{ address: '127.0.0.1', family: 4 }] }),
  fetchErrorCategory: () => 'tool_failed',
}))

const closers: (() => Promise<void>)[] = []

async function smtpServer(): Promise<{ port: number; messages: string[]; snis: (string | false | null | undefined)[] }> {
  const messages: string[] = []
  const snis: (string | false | null | undefined)[] = []
  const pair = {
    key: await readFile(path.join(import.meta.dirname, 'fixtures', 'mail-key.pem')),
    cert: await readFile(path.join(import.meta.dirname, 'fixtures', 'mail-cert.pem')),
  }
  let secure = false
  let buffer = ''
  let data = ''
  let inData = false
  let socket: net.Socket
  const attach = (current: net.Socket, greet: boolean) => {
    socket = current
    if (greet) socket.write('220 tls smtp\r\n')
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
        if (line.startsWith('EHLO')) socket.write(secure ? '250-tls\r\n250 AUTH PLAIN\r\n' : '250-tls\r\n250 STARTTLS\r\n')
        else if (line.startsWith('STARTTLS')) {
          socket.write('220 go\r\n')
          secure = true
          tlsServer.emit('connection', socket)
        } else if (line.startsWith('AUTH')) socket.write('235 ok\r\n')
        else if (line.startsWith('DATA')) {
          inData = true
          socket.write('354 go\r\n')
        } else if (line.startsWith('QUIT')) socket.end('221 bye\r\n')
        else socket.write('250 ok\r\n')
      }
    })
    socket.on('error', () => undefined)
  }
  const tlsServer = tls.createServer(pair, (tlsSocket) => {
    snis.push(tlsSocket.servername)
    attach(tlsSocket, false)
  })
  const server = net.createServer((plain) => {
    secure = false
    buffer = ''
    data = ''
    inData = false
    attach(plain, true)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(() => new Promise((resolve) => {
    ;(server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
    server.close(() => resolve())
  }))
  return { port: (server.address() as { port: number }).port, messages, snis }
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

const account = (smtpPort: number, smtpHost: string) => ({
  email: 'owner@example.test', username: 'owner@example.test', authCode: 'x',
  imapHost: smtpHost, imapPort: 1, smtpHost, smtpPort, secure: true,
})

describe('mail sending over STARTTLS', () => {
  it('puts the name into tls.servername and verifies it against the CA', async () => {
    const ca = await readFile(path.join(import.meta.dirname, 'fixtures', 'mail-ca.pem'))
    const smtp = await smtpServer()
    const seen: { tls?: { servername?: string } }[] = []
    const original = nodemailer.createTransport
    const spy = vi.spyOn(nodemailer, 'createTransport').mockImplementation((options) => {
      seen.push(options as { tls?: { servername?: string } })
      return original(options)
    })
    try {
      await sendMail(account(smtp.port, 'localhost'), { to: 'to@example.test', subject: 'tls', text: 'body' }, { ca })
      expect(seen[0]?.tls?.servername).toBe('localhost')
      expect(smtp.snis).toEqual(['localhost'])
      expect(smtp.messages).toHaveLength(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('verifies an IP literal against its IP SAN without SNI', async () => {
    const ca = await readFile(path.join(import.meta.dirname, 'fixtures', 'mail-ca.pem'))
    const smtp = await smtpServer()
    await sendMail(account(smtp.port, '127.0.0.1'), { to: 'to@example.test', subject: 'tls', text: 'body' }, { ca })
    expect(smtp.snis[0]).toBeFalsy()
    expect(smtp.messages).toHaveLength(1)
  })

  it('fails a name outside the certificate SAN', async () => {
    const ca = await readFile(path.join(import.meta.dirname, 'fixtures', 'mail-ca.pem'))
    const smtp = await smtpServer()
    await expect(sendMail(account(smtp.port, 'wrong.example.test'), { to: 'to@example.test', subject: 'tls', text: 'body' }, { ca })).rejects.toThrow()
    expect(smtp.messages).toHaveLength(0)
  })

  it('fails a wrong CA', async () => {
    const wrong = await readFile(path.join(import.meta.dirname, 'fixtures', 'mail-cert.pem'))
    const smtp = await smtpServer()
    await expect(sendMail(account(smtp.port, 'localhost'), { to: 'to@example.test', subject: 'tls', text: 'body' }, { ca: wrong })).rejects.toThrow()
    expect(smtp.messages).toHaveLength(0)
  })

  it('keeps 465 implicit TLS options', async () => {
    const seen: { secure?: boolean; requireTLS?: boolean; servername?: string; tls?: { servername?: string } }[] = []
    const spy = vi.spyOn(nodemailer, 'createTransport').mockImplementation((options) => {
      seen.push(options as (typeof seen)[number])
      return { sendMail: async () => undefined, close: () => undefined } as unknown as ReturnType<typeof nodemailer.createTransport>
    })
    try {
      await sendMail({ ...account(465, 'localhost'), secure: true }, { to: 'to@example.test', subject: 'tls', text: 'body' })
      expect(seen[0]).toMatchObject({ secure: true, requireTLS: false, servername: 'localhost', tls: { servername: 'localhost' } })
    } finally {
      spy.mockRestore()
    }
  })
})
