import net from 'node:net'
import tls from 'node:tls'

import { ConnectorError } from './types.js'

export interface MailAccount {
  email: string
  username: string
  authCode: string
  imapHost: string
  imapPort: number
  smtpHost: string
  smtpPort: number
  secure: boolean
}

function connect(host: string, port: number, secure: boolean, timeoutMs = 20_000): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host }, () => resolve(socket))
      : net.connect({ host, port }, () => resolve(socket))
    socket.setTimeout(timeoutMs)
    socket.once('timeout', () => {
      socket.destroy()
      reject(new ConnectorError('connect_failed', `连接 ${host}:${port} 超时`))
    })
    socket.once('error', (error) => reject(new ConnectorError('connect_failed', error.message)))
  })
}

/** Line-oriented reader with an idle deadline; every command waits its reply. */
class LineReader {
  #buffer = ''
  #waiter: { resolve: (line: string) => void; reject: (error: Error) => void } | undefined
  #failed: Error | undefined

  constructor(socket: net.Socket) {
    socket.on('data', (chunk: Buffer) => {
      this.#buffer += chunk.toString('utf8')
      this.#flush()
    })
    socket.on('error', (error) => this.#break(error))
    socket.on('close', () => this.#break(new Error('连接被对方关闭')))
    socket.on('timeout', () => this.#break(new Error('连接超时')))
  }

  #break(error: Error): void {
    this.#failed = error
    this.#flush()
  }

  #flush(): void {
    const waiter = this.#waiter
    if (!waiter) {
      if (this.#failed && this.#buffer === '') return
      return
    }
    const index = this.#buffer.indexOf('\n')
    if (index >= 0) {
      const line = this.#buffer.slice(0, index).replace(/\r$/, '')
      this.#buffer = this.#buffer.slice(index + 1)
      this.#waiter = undefined
      waiter.resolve(line)
      return
    }
    const error = this.#failed
    if (!error) return
    this.#waiter = undefined
    this.#buffer = ''
    waiter.reject(error)
  }

  next(): Promise<string> {
    const index = this.#buffer.indexOf('\n')
    if (index >= 0) {
      const line = this.#buffer.slice(0, index).replace(/\r$/, '')
      this.#buffer = this.#buffer.slice(index + 1)
      return Promise.resolve(line)
    }
    const { promise, resolve, reject } = Promise.withResolvers<string>()
    this.#waiter = { resolve, reject }
    return promise
  }

  rest(): string {
    const text = this.#buffer
    this.#buffer = ''
    return text
  }

  unshift(text: string): void {
    this.#buffer = text + this.#buffer
  }
}

export class ImapClient {
  readonly #socket: net.Socket
  readonly #reader: LineReader
  #seq = 0

  private constructor(socket: net.Socket) {
    this.#socket = socket
    this.#reader = new LineReader(socket)
  }

  static async open(account: MailAccount): Promise<ImapClient> {
    const socket = await connect(account.imapHost, account.imapPort, account.secure)
    const client = new ImapClient(socket)
    const greeting = await client.#reader.next()
    if (!/^\* OK/i.test(greeting)) throw new ConnectorError('connect_failed', `IMAP 问候不对：${greeting.slice(0, 80)}`)
    try {
      await client.login(account)
    } catch (error) {
      socket.destroy()
      throw error
    }
    return client
  }

  async login(account: MailAccount): Promise<void> {
    await this.#command(`LOGIN ${quote(account.username)} ${quote(account.authCode)}`)
  }

  async #command(text: string, tolerate = false): Promise<string[]> {
    const tag = `A${++this.#seq}`
    this.#socket.write(`${tag} ${text}\r\n`)
    const lines: string[] = []
    for (;;) {
      const line = await this.#reader.next()
      lines.push(line)
      if (line.startsWith(`${tag} `)) {
        if (!tolerate && !/^\S+ OK/i.test(line)) throw imapError(lines.join('\n'))
        return lines
      }
    }
  }

  async listMailboxes(): Promise<string[]> {
    const lines = await this.#command('LIST "" "*"')
    return lines.flatMap((line) => {
      const match = /^\* LIST \([^)]*\) "[^"]*" (.*)$/.exec(line)
      return match ? [unquote(match[1] ?? '')] : []
    })
  }

  async select(mailbox: string): Promise<number> {
    const lines = await this.#command(`SELECT ${quote(mailbox)}`)
    const match = lines.find((line) => /^\* \d+ EXISTS/.test(line))
    return match ? Number(/\d+/.exec(match)?.[0] ?? 0) : 0
  }

  /** Newest `limit` messages as uid + header block. */
  async recent(mailbox: string, limit: number): Promise<{ uid: number; header: string }[]> {
    await this.select(mailbox)
    const search = await this.#command('UID SEARCH ALL')
    const uids = (search.find((line) => line.startsWith('* SEARCH')) ?? '').replace('* SEARCH', '').trim()
    const wanted = uids === '' ? [] : uids.split(/\s+/).slice(-limit)
    if (wanted.length === 0) return []
    const set = wanted.join(',')
    this.#socket.write(`A${++this.#seq} UID FETCH ${set} (BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE)])\r\n`)
    const out: { uid: number; header: string }[] = []
    let current: { uid: number; header: string } | undefined
    for (;;) {
      const line = await this.#reader.next()
      if (/^A\d+ (OK|NO|BAD)/.test(line)) break
      const lead = /^\* \d+ FETCH \(UID (\d+) \{(\d+)\}/.exec(line)
      if (lead) {
        current = { uid: Number(lead[1]), header: '' }
        out.push(current)
        continue
      }
      if (current && line === ')') {
        current = undefined
        continue
      }
      if (current && line !== '') current.header += `${line}\n`
    }
    return out
  }

  async read(mailbox: string, uid: number): Promise<string> {
    await this.select(mailbox)
    this.#socket.write(`A${++this.#seq} UID FETCH ${uid} (BODY.PEEK[])\r\n`)
    let body = ''
    let inBody = false
    for (;;) {
      const line = await this.#reader.next()
      if (/^A\d+ (OK|NO|BAD)/.test(line)) break
      if (/^\* \d+ FETCH \(.*\{(\d+)\}/.test(line)) {
        inBody = true
        const size = Number(/^.*\{(\d+)\}/.exec(line)?.[1] ?? 0)
        // Read exactly `size` bytes; the reader already consumed the length line.
        body += await this.#readBytes(size)
        continue
      }
      if (inBody && line === ')') inBody = false
    }
    return body
  }

  async #readBytes(size: number): Promise<string> {
    let text = this.#reader.rest()
    while (Buffer.byteLength(text, 'utf8') < size) {
      const line = await this.#reader.next()
      text += `${line}\r\n`
    }
    const bytes = Buffer.from(text, 'utf8')
    this.#reader.unshift(bytes.subarray(size).toString('utf8'))
    return bytes.subarray(0, size).toString('utf8')
  }

  close(): void {
    this.#socket.write('A999 LOGOUT\r\n')
    this.#socket.end()
  }
}

export async function sendMail(account: MailAccount, message: { to: string; subject: string; text: string }): Promise<void> {
  const socket = await connect(account.smtpHost, account.smtpPort, account.secure)
  const reader = new LineReader(socket)
  const say = async (line: string): Promise<string> => {
    socket.write(`${line}\r\n`)
    let reply = await reader.next()
    while (/^\d{3}-/.test(reply)) reply = await reader.next()
    if (!/^[23]/.test(reply)) throw smtpError(reply)
    return reply
  }
  try {
    await reader.next()
    await say(`EHLO zing.local`)
    const auth = Buffer.from(`\u0000${account.username}\u0000${account.authCode}`).toString('base64')
    await say(`AUTH PLAIN ${auth}`)
    await say(`MAIL FROM:<${account.email}>`)
    await say(`RCPT TO:<${message.to}>`)
    await say('DATA')
    const body = [
      `From: ${account.email}`,
      `To: ${message.to}`,
      `Subject: ${mimeSubject(message.subject)}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      `Date: ${new Date().toUTCString()}`,
      '',
      message.text.replace(/\n\./g, '\n..'),
      '.',
    ].join('\r\n')
    await say(body)
    socket.write('QUIT\r\n')
  } finally {
    socket.end()
  }
}

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function unquote(value: string): string {
  return value.replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1')
}

function imapError(text: string): ConnectorError {
  if (/AUTHENTICATIONFAILED|LOGIN failed|invalid credentials/i.test(text)) {
    return new ConnectorError('token_invalid', '邮箱授权码不对')
  }
  return new ConnectorError('upstream_error', text.split('\n').at(-1)?.slice(0, 200) ?? 'IMAP 报错')
}

function smtpError(reply: string): ConnectorError {
  if (/^5/.test(reply)) {
    if (/auth|credential|535|534/i.test(reply)) return new ConnectorError('token_invalid', `发信认证失败：${reply.slice(0, 120)}`)
    return new ConnectorError('upstream_error', `发信被拒：${reply.slice(0, 120)}`)
  }
  return new ConnectorError('connect_failed', `SMTP 出错：${reply.slice(0, 120)}`)
}

function mimeSubject(subject: string): string {
  if (/^[\x20-\x7e]*$/.test(subject)) return subject
  return `=?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`
}
