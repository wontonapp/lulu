import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'

function mask(text: string, env: Record<string, string>): string {
  for (const secret of Object.values(env).filter((value) => value.length >= 4).sort((a, b) => b.length - a.length)) {
    text = text.split(secret).join(`••••${secret.slice(-4)}`)
  }
  return text
}

export interface StdioSpec {
  taskId: string
  userId: string
  command: string
  cwd?: string
  env: Record<string, string>
  user: number
  projectId?: string
}

/**
 * MCP stdio transport backed by sandboxd: the server runs in the user's sandbox
 * as a second uid, so the Agent's shell cannot read its environment. Messages
 * travel as NDJSON; the token only ever appears in a POST body.
 */
export class SandboxStdioTransport implements Transport {
  readonly #base: string
  readonly #key: string
  readonly #spec: StdioSpec
  #id: string | undefined
  #reader: AbortController | undefined
  #sendChain: Promise<void> = Promise.resolve()
  #closed = false
  host = ''

  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: <T extends JSONRPCMessage>(message: T) => void

  constructor(base: string, key: string, spec: StdioSpec) {
    this.#base = base.replace(/\/$/, '')
    this.#key = key
    this.#spec = spec
  }

  #headers(): Record<string, string> {
    return this.#key ? { 'x-sandbox-key': this.#key } : {}
  }

  /** Brings the sandbox up so the caller can write its egress ACL first. */
  async prepare(): Promise<string> {
    const response = await fetch(`${this.#base}/mcp/ensure`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.#headers() },
      body: JSON.stringify({ taskId: this.#spec.taskId, userId: this.#spec.userId, projectId: this.#spec.projectId }),
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) throw new Error(`sandboxd mcp ensure ${response.status}: ${(await response.text()).slice(0, 300)}`)
    return ((await response.json()) as { host: string }).host
  }

  async start(): Promise<void> {
    process.stderr.write(`[connector-mcp] start ${mask(this.#spec.command, this.#spec.env)} env=${Object.keys(this.#spec.env).join(',')}\n`)
    const response = await fetch(`${this.#base}/mcp/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.#headers() },
      body: JSON.stringify(this.#spec),
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) throw new Error(`sandboxd mcp open ${response.status}: ${(await response.text()).slice(0, 300)}`)
    const opened = (await response.json()) as { id: string; host: string }
    this.#id = opened.id
    this.host = opened.host
    void this.#read()
  }

  async #read(): Promise<void> {
    const id = this.#id
    if (!id) return
    this.#reader = new AbortController()
    try {
      const response = await fetch(`${this.#base}/mcp/${id}/out`, {
        headers: this.#headers(),
        signal: this.#reader.signal,
      })
      if (!response.ok || !response.body) throw new Error(`sandboxd mcp stream ${response.status}`)
      let buffer = ''
      let stdout = ''
      let stderr = ''
      const decoder = new TextDecoder()
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk as Uint8Array, { stream: true })
        let index
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).trim()
          buffer = buffer.slice(index + 1)
          if (line === '') continue
          const frame = JSON.parse(line) as { stream?: string; chunk?: string; end?: { exitCode: number; timedOut?: boolean; error?: string } }
          if (frame.end) {
            if (frame.end.exitCode !== 0 && !this.#closed) {
              const detail = mask(frame.end.error ?? stderr.trim().split('\n').slice(-4).join(' | '), this.#spec.env)
              const failure = new Error(`MCP server exited with ${frame.end.exitCode}${frame.end.timedOut ? ' (timeout)' : ''}${detail ? `: ${detail}` : ''}`)
              process.stderr.write(`[connector-mcp] ${failure.message}\n`)
              this.onerror?.(failure)
            }
            this.#finish()
            return
          }
          if (frame.stream === 'stderr' && frame.chunk) stderr = `${stderr}${frame.chunk}`.slice(-2_000)
          if (frame.stream === 'stdout' && frame.chunk) {
            stdout += frame.chunk
            let end
            while ((end = stdout.indexOf('\n')) >= 0) {
              const text = stdout.slice(0, end).trim()
              stdout = stdout.slice(end + 1)
              if (text === '') continue
              try {
                this.onmessage?.(JSON.parse(text) as JSONRPCMessage)
              } catch {
                // A server that logs to stdout pollutes it; ignore non-JSON.
              }
            }
          }
        }
      }
      this.#finish()
    } catch (error) {
      if (this.#closed) return
      this.onerror?.(error instanceof Error ? error : new Error(String(error)))
      this.#finish()
    }
  }

  #finish(): void {
    if (this.#closed) return
    this.#closed = true
    this.onclose?.()
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const id = this.#id
    if (!id) throw new Error('transport not started')
    const body = `${JSON.stringify(message)}\n`
    this.#sendChain = this.#sendChain.then(async () => {
      const response = await fetch(`${this.#base}/mcp/${id}/in`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain', ...this.#headers() },
        body,
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) throw new Error(`sandboxd mcp write ${response.status}`)
    })
    return this.#sendChain
  }

  async close(): Promise<void> {
    this.#closed = true
    this.#reader?.abort()
    const id = this.#id
    this.#id = undefined
    if (id) {
      await fetch(`${this.#base}/mcp/${id}`, { method: 'DELETE', headers: this.#headers() }).catch(() => undefined)
    }
    this.onclose?.()
  }
}
