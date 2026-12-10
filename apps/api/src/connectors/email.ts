import net from 'node:net'

import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'

import { resolveFetchTarget } from '../fetch-target.js'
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

const TIMEOUT_MS = 20_000

interface Address {
  address: string
  family: 4 | 6
}

/**
 * Public-address check before either protocol connects. A mail host that
 * resolves into the LAN, loopback or link-local space is refused; nothing
 * falls back to an unchecked lookup.
 */
export async function resolveMailTarget(host: string, port: number): Promise<Address[]> {
  const literal = host.replace(/^\[|\]$/g, '')
  try {
    const target = await resolveFetchTarget(new URL(`http://${literal.includes(':') ? `[${literal}]` : literal}:${port}`), [])
    return target.addresses
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'private') {
      const resolved = /→\s*([\d.a-f:]+)/i.exec((error as Error).message)?.[1]
      throw new ConnectorError('egress_blocked', `邮箱服务器在内网，连接器不连内网地址（${host}${resolved ? ` → ${resolved}` : ''}）`)
    }
    throw new ConnectorError('connect_failed', error instanceof Error ? error.message : String(error))
  }
}

function imapFailure(error: unknown): ConnectorError {
  const failed = error as { authenticationFailed?: boolean; message?: string; code?: string }
  if (failed.authenticationFailed) return new ConnectorError('token_invalid', '邮箱授权码不对')
  if (failed.code === 'NoConnection' || failed.code === 'CONNECT_TIMEOUT') {
    return new ConnectorError('connect_failed', `连不上邮件服务器：${failed.message ?? failed.code}`)
  }
  if (/STARTTLS/i.test(failed.message ?? '')) return new ConnectorError('connect_failed', `邮件服务器没开 STARTTLS：${failed.message}`)
  return new ConnectorError('upstream_error', failed.message ?? 'IMAP 出错')
}

/** RFC 6066: IP literals make no valid SNI name; they still need IP SANs. */
export function tlsName(host: string): string | undefined {
  const bare = host.replace(/^\[|\]$/g, '')
  return net.isIP(bare) === 0 ? bare : undefined
}

type TlsOptions = { ca?: Buffer | string }

/** Every attempt dials a validated address; the name only travels as SNI. */
export class ImapClient {
  readonly #client: ImapFlow

  private constructor(client: ImapFlow) {
    this.#client = client
  }

  static async open(account: MailAccount, tlsOptions: TlsOptions = {}): Promise<ImapClient> {
    const addresses = await resolveMailTarget(account.imapHost, account.imapPort)
    let last: ConnectorError | undefined
    for (const target of addresses) {
      const client = new ImapFlow({
        host: target.address,
        port: account.imapPort,
        secure: account.secure,
        doSTARTTLS: !account.secure,
        servername: tlsName(account.imapHost),
        tls: { ...(tlsName(account.imapHost) ? { servername: tlsName(account.imapHost) } : {}), ...(tlsOptions.ca === undefined ? {} : { ca: tlsOptions.ca }) },
        auth: { user: account.username, pass: account.authCode },
        connectionTimeout: TIMEOUT_MS,
        greetingTimeout: TIMEOUT_MS,
        socketTimeout: 60_000,
        logger: false,
      })
      client.on('error', () => undefined)
      try {
        await client.connect()
        return new ImapClient(client)
      } catch (error) {
        const failure = imapFailure(error)
        if (failure.category === 'token_invalid') throw failure
        last = failure
        await client.logout().catch(() => undefined)
      }
    }
    throw last ?? new ConnectorError('connect_failed', `连不上邮件服务器 ${account.imapHost}`)
  }

  async listMailboxes(): Promise<string[]> {
    const list = await this.#client.list()
    return list.map((item) => item.path)
  }

  /** Newest `limit` messages of a mailbox as uid + raw header block. */
  async recent(mailbox: string, limit: number): Promise<{ uid: number; header: string }[]> {
    const lock = await this.#client.getMailboxLock(mailbox)
    try {
      const total = this.#client.mailbox ? this.#client.mailbox.exists : 0
      if (total === 0) return []
      const start = Math.max(1, total - limit + 1)
      const rows = await this.#client.fetchAll(`${start}:*`, { uid: true, headers: ['from', 'to', 'subject', 'date'] })
      return rows.map((row) => ({ uid: row.uid, header: row.headers?.toString('utf8') ?? '' }))
    } finally {
      lock.release()
    }
  }

  async read(mailbox: string, uid: number): Promise<string> {
    const lock = await this.#client.getMailboxLock(mailbox)
    try {
      const message = await this.#client.fetchOne(String(uid), { source: true }, { uid: true })
      if (!message) throw new ConnectorError('upstream_error', '没有这封信')
      return message.source?.toString('utf8') ?? ''
    } finally {
      lock.release()
    }
  }

  close(): void {
    void this.#client.logout().catch(() => undefined)
  }
}

function smtpFailure(error: unknown): ConnectorError {
  const failed = error as { code?: string; responseCode?: number; message?: string }
  if (failed.code === 'EAUTH' || failed.responseCode === 535 || failed.responseCode === 534) {
    return new ConnectorError('token_invalid', `发信认证失败：${failed.message ?? failed.code}`)
  }
  if (failed.code === 'ETLS' || /STARTTLS/i.test(failed.message ?? '')) {
    return new ConnectorError('connect_failed', `邮件服务器没开 STARTTLS：${failed.message}`)
  }
  return new ConnectorError('connect_failed', `发信失败：${failed.message ?? '连不上服务器'}`)
}

export async function sendMail(account: MailAccount, message: { to: string; subject: string; text: string }, tlsOptions: TlsOptions = {}): Promise<void> {
  const addresses = await resolveMailTarget(account.smtpHost, account.smtpPort)
  let last: ConnectorError | undefined
  for (const target of addresses) {
    // 465 is implicit TLS; every other SMTP port negotiates STARTTLS. One secure
    // flag cannot serve IMAP 993 and SMTP 587 at once.
    const smtpSecure = account.secure && account.smtpPort === 465
    const servername = tlsName(account.smtpHost)
    const transport = nodemailer.createTransport({
      host: target.address,
      port: account.smtpPort,
      secure: smtpSecure,
      requireTLS: !smtpSecure,
      servername,
      tls: { ...(servername ? { servername } : {}), ...(tlsOptions.ca === undefined ? {} : { ca: tlsOptions.ca }) },
      auth: { user: account.username, pass: account.authCode },
      name: 'zing.local',
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: 60_000,
    })
    try {
      await transport.sendMail({ from: account.email, to: message.to, subject: message.subject, text: message.text })
      return
    } catch (error) {
      const failure = smtpFailure(error)
      if (failure.category === 'token_invalid') throw failure
      last = failure
    } finally {
      transport.close()
    }
  }
  throw last ?? new ConnectorError('connect_failed', `连不上邮件服务器 ${account.smtpHost}`)
}
