import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export type FakeQrStatus = 'wait' | 'scaned' | 'need_verifycode' | 'verify_code_blocked' | 'expired' | 'confirmed' | 'binded_redirect' | 'scaned_but_redirect'

const TOKEN = 'fake-bot-token-1234'

/** The smallest iLink surface the channel uses. */
export class FakeIlink {
  readonly server: Server
  url = ''
  status: FakeQrStatus = 'wait'
  redirectHost: string | null = null
  breakNext = false
  qrCount = 0
  qrCodes: string[] = []
  verifyCodes: string[] = []
  starts = 0
  stops = 0
  sent: { to: string; text: string; context?: string; clientId?: string; kind?: number; fileName?: string; mediaParam?: string }[] = []
  /** Updates handed to the next getupdates call. */
  updates: unknown[] = []
  media = new Map<string, Buffer>()
  updatesErrcode: number | null = null
  updateCalls = 0
  downloadCalls = 0
  uploads = 0
  uploadRedirects = 0
  uploaded = new Map<string, Buffer>()
  #downloadGate: { promise: Promise<void>; open: () => void } | null = null
  #sendGate: { promise: Promise<void>; open: () => void } | null = null
  sendErrcode: number | null = null
  /** Overrides the whole sendmessage response with this JSON body. */
  sendPayload: Record<string, unknown> | null = null
  /** Overrides the sendmessage response with this raw body. */
  sendRaw: string | null = null
  sendStatus = 200
  /** Consumed before sendPayload, one body per send. */
  sendSequence: Record<string, unknown>[] = []
  sendDelayMs = 0
  sendCalls = 0
  cursor = ''

  constructor() {
    this.server = createServer((request, response) => void this.#handle(request, response).catch(() => undefined))
  }

  async listen(): Promise<string> {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.server.listen(0, '127.0.0.1', resolve)
    await promise
    const address = this.server.address()
    this.url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
    return this.url
  }

  async close(): Promise<void> {
    this.releaseDownloads()
    this.releaseSends()
    ;(this.server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
    const { promise, resolve } = Promise.withResolvers<void>()
    this.server.close(() => resolve())
    return promise
  }

  confirm(): void {
    this.status = 'confirmed'
  }

  /** Hold /download responses until releaseDownloads(). */
  holdDownloads(): void {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.#downloadGate = { promise, open: resolve }
  }

  releaseDownloads(): void {
    this.#downloadGate?.open()
    this.#downloadGate = null
  }

  /** Hold /sendmessage responses until releaseSends(). */
  holdSends(): void {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.#sendGate = { promise, open: resolve }
  }

  releaseSends(): void {
    this.#sendGate?.open()
    this.#sendGate = null
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://fake')
    if (this.breakNext) {
      this.breakNext = false
      response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ ret: 1, errmsg: 'boom' }))
      return
    }
    if (url.pathname.endsWith('/ilink/bot/get_bot_qrcode')) {
      this.qrCount += 1
      const qrcode = `qr-${this.qrCount}`
      this.qrCodes.push(qrcode)
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ qrcode, qrcode_img_content: `https://weixin.example/q/${qrcode}`, ret: 0 }))
      return
    }
    if (url.pathname.endsWith('/ilink/bot/get_qrcode_status')) {
      const verify = url.searchParams.get('verify_code')
      if (verify) this.verifyCodes.push(verify)
      if (this.status === 'confirmed') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          status: 'confirmed',
          bot_token: TOKEN,
          ilink_bot_id: 'bot-9@im.bot',
          ilink_user_id: 'owner-42@im.wechat',
          baseurl: this.url,
        }))
        return
      }
      if (this.status === 'scaned_but_redirect' && this.redirectHost) {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: this.status, redirect_host: this.redirectHost }))
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: this.status }))
      return
    }
    if (url.pathname.endsWith('/ilink/bot/msg/notifystart')) {
      this.starts += 1
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ret: 0 }))
      return
    }
    if (url.pathname.endsWith('/ilink/bot/msg/notifystop')) {
      this.stops += 1
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ret: 0 }))
      return
    }
    if (url.pathname.endsWith('/ilink/bot/getupdates')) {
      this.updateCalls += 1
      if (this.updatesErrcode !== null) {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ret: this.updatesErrcode, errcode: this.updatesErrcode, errmsg: 'session timeout' }))
        return
      }
      const messages = this.updates.splice(0)
      this.cursor = `c-${this.cursor.length + messages.length}`
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ret: 0, msgs: messages, get_updates_buf: this.cursor, longpolling_timeout_ms: 300 }))
      return
    }
    if (url.pathname.endsWith('/ilink/bot/getuploadurl')) {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { filekey?: string }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ret: 0, upload_full_url: `${this.url}/upload?filekey=${encodeURIComponent(body.filekey ?? '')}` }))
      return
    }
    if (url.pathname.endsWith('/upload')) {
      if (this.uploadRedirects > 0) {
        this.uploadRedirects -= 1
        response.writeHead(302, { location: `${this.url}/upload` }).end()
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const bytes = Buffer.concat(chunks)
      this.uploads += 1
      this.uploaded.set(url.searchParams.get('filekey') ?? '', bytes)
      response.writeHead(200, { 'x-encrypted-param': `up-${this.uploads}` }).end()
      return
    }
    if (url.pathname.endsWith('/download')) {
      this.downloadCalls += 1
      await this.#downloadGate?.promise
      const bytes = this.media.get(url.searchParams.get('encrypted_query_param') ?? '')
      if (!bytes) {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length }).end(bytes)
      return
    }
    if (url.pathname.endsWith('/ilink/bot/sendmessage')) {
      this.sendCalls += 1
      if (this.#sendGate) await this.#sendGate.promise
      if (this.sendDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.sendDelayMs))
      const queued = this.sendSequence.shift()
      if (queued) {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(queued))
        return
      }
      if (this.sendRaw !== null) {
        response.writeHead(this.sendStatus, { 'content-type': 'application/json' }).end(this.sendRaw)
        return
      }
      if (this.sendPayload !== null) {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(this.sendPayload))
        return
      }
      if (this.sendErrcode !== null) {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ret: this.sendErrcode, errcode: this.sendErrcode, errmsg: 'session timeout' }))
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { msg?: { to_user_id?: string; context_token?: string; client_id?: string; item_list?: { type?: number; text_item?: { text?: string }; image_item?: { media?: { encrypt_query_param?: string } }; file_item?: { file_name?: string; media?: { encrypt_query_param?: string } } }[] } }
      const item = body.msg?.item_list?.[0]
      this.sent.push({
        to: body.msg?.to_user_id ?? '',
        text: item?.text_item?.text ?? '',
        ...(body.msg?.context_token ? { context: body.msg.context_token } : {}),
        ...(body.msg?.client_id ? { clientId: body.msg.client_id } : {}),
        ...(item?.type ? { kind: item.type } : {}),
        ...(item?.file_item?.file_name ? { fileName: item.file_item.file_name } : {}),
        ...(item?.image_item?.media?.encrypt_query_param ? { mediaParam: item.image_item.media.encrypt_query_param } : {}),
      })
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ret: 0, message_id: String(this.sent.length) }))
      return
    }
    if (url.pathname.endsWith('/ilink/bot/getconfig')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ret: 0, typing_ticket: 'ticket-1' }))
      return
    }
    if (url.pathname.endsWith('/ilink/bot/sendtyping')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ret: 0 }))
      return
    }
    response.writeHead(404).end()
  }
}

export const FAKE_TOKEN = TOKEN
export const FAKE_OWNER = 'owner-42@im.wechat'
