import { randomUUID } from 'node:crypto'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type {
  AcquireRequest,
  AcquireResponse,
  ErrorBody,
  ExecResult,
  ExecStreamEvent,
  HealthResponse,
  ReleaseRequest,
  ResizeRequest,
  ResizeResponse,
  SandboxView,
  StatsResponse,
  Tier,
} from '@atelier/sandbox'
import websocket from '@fastify/websocket'
import { createLimit, LimitBusy } from '@cellar/shared'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import { WebSocket } from 'ws'

import type { SandboxdConfig } from './config.js'
import { DockerBox } from './docker.js'
import { ExecCancelled, type ExecHandle } from './exec.js'
import { classify } from './l0.js'
import { cleanLogs, convertible, OfficeError, PROFILE_XCU, readProduced, readProducedText } from './office.js'
import { prometheus } from './metrics.js'
import { CapacityError, NotFoundError, Pool } from './pool.js'

const { version: VERSION } = createRequire(import.meta.url)('../package.json') as { version: string }

const KEEPALIVE_MS = 10_000

export interface ServerDeps {
  config: SandboxdConfig
  docker: DockerBox
  pool: Pool
  mirage: boolean
}

function fail(code: string, message: string, status: number, reply: { code: (n: number) => { send: (b: ErrorBody) => unknown } }): unknown {
  return reply.code(status).send({ error: { code, message } })
}

export function buildServer(deps: ServerDeps): FastifyInstance {
  const { config, docker, pool } = deps
  const calls = new Map<string, AbortController>()
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' }, bodyLimit: 1024 * 1024 })
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 64 * 1024 * 1024 }, (_request, body, done) => done(null, body))

  app.register(websocket)

  app.addHook('onRequest', async (request, reply) => {
    // Health and the office converter stay open on loopback; browser routes
    // need the key because the page CDP itself carries no headers.
    if (request.url.startsWith('/healthz') || request.url.startsWith('/office/convert')) return
    const key = request.headers['x-sandbox-key']
    const auth = request.headers.authorization
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined
    if (key !== config.key && bearer !== config.key) {
      return fail('unauthorized', 'bad or missing x-sandbox-key', 401, reply)
    }
  })

  const mapError = (error: unknown, reply: { code: (n: number) => { send: (b: ErrorBody) => unknown } }): unknown => {
    if (error instanceof CapacityError) return fail('capacity', error.message, 429, reply)
    if (error instanceof NotFoundError) return fail('not_found', error.message, 404, reply)
    if (error instanceof ExecCancelled) return fail('cancelled', 'call cancelled', 409, reply)
    const message = error instanceof Error ? error.message : String(error)
    app.log.warn({ message }, 'sandboxd')
    return fail('internal', message, 500, reply)
  }

  // Health must answer even while Docker's API is slow (busy host, many
  // containers); both facts are refreshed in the background.
  let checked = false
  let dockerOk = false
  let runtimes: Record<string, boolean> = {}
  const refresh = async (): Promise<void> => {
    dockerOk = await Promise.race([
      docker.ping().catch(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(dockerOk), 1_500)),
    ])
    runtimes = await Promise.race([
      docker.runtimes(),
      new Promise<Record<string, boolean>>((resolve) => setTimeout(() => resolve(runtimes), 3_000)),
    ])
    checked = true
  }
  let refreshTimer: NodeJS.Timeout | undefined
  let refreshedAt = 0
  const refreshNow = async (): Promise<void> => {
    await refresh()
    refreshedAt = Date.now()
  }
  /** Keep health fresh only while something runs; idle daemon sleeps. */
  const followWork = (): void => {
    clearTimeout(refreshTimer)
    const counts = pool.counts()
    if (counts.sandboxes === 0 && counts.queue === 0) return
    refreshTimer = setTimeout(() => {
      void refreshNow().finally(followWork)
    }, 10_000)
    refreshTimer.unref()
  }
  void refreshNow()
  app.addHook('onClose', async () => clearTimeout(refreshTimer))

  app.get('/healthz', async () => {
    if (checked && Date.now() - refreshedAt > 1_000) await refreshNow()
    const counts = pool.counts()
    const healthy = dockerOk && Object.values(runtimes).every(Boolean)
    const status: HealthResponse['status'] = checked ? (healthy ? 'ok' : 'degraded') : 'pending'
    const body: HealthResponse = {
      status,
      version: VERSION,
      docker: dockerOk,
      runtimes,
      mirage: deps.mirage,
      sandboxes: counts.sandboxes,
      queue: counts.queue,
      now: new Date().toISOString(),
    }
    return body
  })

  app.post<{ Body: AcquireRequest }>('/acquire', async (request, reply) => {
    try {
      const answer = await pool.acquire(request.body)
      followWork()
      if (answer.status === 'queued') reply.code(202)
      return answer
    } catch (error) {
      return mapError(error, reply)
    }
  })

  app.post<{ Body: { taskId: string; userId: string; tier?: 'L0' | 'L1' | 'L2' } }>('/release', async (request, reply) => {
    try {
      const body = request.body as ReleaseRequest
      await pool.release(body.taskId, body.tier)
      followWork()
      return { ok: true }
    } catch (error) {
      return mapError(error, reply)
    }
  })

  app.post<{ Body: { taskId: string } }>('/pause', async (request, reply) => {
    try {
      await pool.pause(request.body.taskId)
      return { ok: true }
    } catch (error) {
      return mapError(error, reply)
    }
  })

  app.post<{ Body: { taskId: string; tier?: 'L0' | 'L1' | 'L2' } }>('/destroy', async (request, reply) => {
    try {
      await pool.destroy(request.body.taskId, request.body.tier, 'api')
      return { ok: true }
    } catch (error) {
      return mapError(error, reply)
    }
  })

  // Office preview: the API has no Docker socket any more, so it hands us one
  // file and gets a PDF or text back. The converter runs in a throwaway gVisor
  // container with no network and only this file mounted read-only. Two run at
  // a time; the rest wait briefly and are refused once the queue is full.
  const officeLimit = createLimit(2, 8, 15_000)
  app.post<{ Querystring: { name?: string; to?: string } }>(
    '/office/convert',
    { bodyLimit: 64 * 1024 * 1024 },
    async (request, reply) => {
      const raw = request.body
      if (!Buffer.isBuffer(raw) || raw.length === 0) return fail('invalid_input', 'empty office file', 400, reply)
      const ext = path.extname(String(request.query.name ?? '')).toLowerCase()
      if (ext === '' || !convertible(`x${ext}`)) return fail('invalid_input', 'unsupported file extension', 400, reply)
      const toText = request.query.to === 'txt'
      try {
        const result = await officeLimit(() => convert(raw, ext, toText, reply))
        if (result.text !== undefined) return reply.header('content-type', 'text/plain; charset=utf-8').send(result.text)
        return reply.header('content-type', 'application/pdf').header('content-length', result.pdf!.length).send(result.pdf)
      } catch (error) {
        if (error instanceof LimitBusy) return fail('busy', 'office preview busy', 503, reply)
        if (error instanceof OfficeError) return fail(error.code, error.message, error.code === 'unopenable' ? 422 : error.code === 'timeout' ? 504 : 502, reply)
        return fail('internal', error instanceof Error ? error.message : String(error), 502, reply)
      }
    },
  )

  async function convert(
    raw: Buffer,
    ext: string,
    toText: boolean,
    reply: FastifyReply,
  ): Promise<{ pdf?: Buffer; text?: string }> {
    const dir = await mkdtemp(path.join(tmpdir(), 'office-'))
    const inputDir = path.join(dir, 'in')
    const outputDir = path.join(dir, 'out')
    let container: Awaited<ReturnType<typeof docker.raw.createContainer>> | undefined
    let closed = false
    // A client that goes away must not keep a converter slot for 90 s.
    reply.raw.once('close', () => {
      if (closed || reply.raw.writableFinished) return
      closed = true
      void container?.kill().catch(() => undefined)
    })
    try {
      // 0700 on the parent keeps other host users out even though the mounted
      // children need 0755/0777 for the container's uid.
      await chmod(dir, 0o700)
      const { mkdir } = await import('node:fs/promises')
      await Promise.all([mkdir(inputDir), mkdir(outputDir)])
      await Promise.all([chmod(inputDir, 0o755), chmod(outputDir, 0o777)])
      const profileDir = path.join(dir, 'profile')
      await mkdir(profileDir)
      await chmod(profileDir, 0o777)
      await writeFile(path.join(profileDir, 'registrymodifications.xcu'), PROFILE_XCU, { mode: 0o644 })
      const input = path.join(inputDir, `source${ext}`)
      await writeFile(input, raw, { mode: 0o644 })
      const filter = toText ? (/^\.(xlsx?|ods)$/.test(ext) ? 'csv:Text - txt - csv (StarCalc):44,34,76' : 'txt:Text') : 'pdf'
      container = await docker.raw.createContainer({
        Image: config.image,
        Cmd: [
          'soffice', '--headless', '--norestore', '--nolockcheck', '--nodefault',
          '-env:UserInstallation=file:///profile',
          '--convert-to', filter, '--outdir', '/out', `/in/${path.basename(input)}`,
        ],
        User: `${config.sandboxUid}:${config.sandboxUid}`,
        HostConfig: {
          Runtime: config.runtimes.L1,
          NetworkMode: 'none',
          ReadonlyRootfs: true,
          Tmpfs: { '/tmp': 'rw,size=256m,mode=1777' },
          Binds: [`${inputDir}:/in:ro`, `${outputDir}:/out:rw`, `${profileDir}:/profile:rw`],
          Memory: 1024 * 1024 * 1024,
          NanoCpus: 1_000_000_000,
          PidsLimit: 256,
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges'],
        },
      })
      await container.start()
      const result = await Promise.race([
        container.wait() as Promise<{ StatusCode?: number }>,
        new Promise<{ StatusCode: number }>((resolve) => setTimeout(() => resolve({ StatusCode: -1 }), 90_000)),
      ])
      const timedOut = result.StatusCode === -1
      if (timedOut) await container.kill().catch(() => undefined)
      const produced = path.join(outputDir, toText ? `source.${/^\.(xlsx?|ods)$/.test(ext) ? 'csv' : 'txt'}` : 'source.pdf')
      const name = path.basename(produced)
      if (result.StatusCode !== 0 || timedOut) {
        const logs = Buffer.from(await container.logs({ stdout: true, stderr: true }).catch(() => Buffer.alloc(0)))
        if (timedOut) throw new OfficeError('timeout', 'conversion timed out')
        throw new OfficeError('internal', cleanLogs(logs, dir).slice(-800) || `soffice exit ${result.StatusCode}`)
      }
      try {
        if (toText) return { text: await readProducedText(outputDir, name) }
        return { pdf: await readProduced(outputDir, name) }
      } catch (error) {
        // Status 0 but no usable file: usually an encrypted or corrupt document;
        // LibreOffice prints its reason and still exits 0.
        const logs = Buffer.from(await container.logs({ stdout: true, stderr: true }).catch(() => Buffer.alloc(0)))
        const reason = cleanLogs(logs, dir)
        throw new OfficeError('unopenable', reason ? `这个文件打不开：${reason.slice(-500)}` : '这个文件打不开，可能是坏了或者加了密码')
      }
    } finally {
      closed = true
      await container?.remove({ force: true }).catch(() => undefined)
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  app.post<{ Body: ResizeRequest }>('/resize', async (request, reply) => {
    try {
      const answer: ResizeResponse = await pool.resize(request.body.taskId, request.body.cpu, request.body.memoryMb)
      return answer
    } catch (error) {
      return mapError(error, reply)
    }
  })

  app.get<{ Params: { taskId: string } }>('/queue/:taskId', async (request) => {
    const position = pool.queuePosition(request.params.taskId)
    return { queuePosition: position }
  })

  app.get('/stats', async (): Promise<StatsResponse> => pool.stats())

  app.get('/metrics', async (_request, reply) => {
    const stats = await pool.stats()
    return reply.header('content-type', 'text/plain; version=0.0.4; charset=utf-8').send(prometheus(stats, VERSION))
  })

  app.get<{ Params: { taskId: string } }>('/sandbox/:taskId', async (request, reply) => {
    const found = pool.find(request.params.taskId)
    if (!found) return fail('not_found', 'no sandbox for task', 404, reply)
    const entry = await pool.touch(found.taskId, found.tier).catch(() => found)
    return {
      sandboxId: entry.sandboxId,
      taskId: entry.taskId,
      tier: entry.tier,
      state: entry.state,
      cpu: entry.cpu,
      memoryMb: entry.memoryMb,
      createdAt: entry.createdAt,
      cdpUrl: entry.cdpPort ? `http://127.0.0.1:${config.port}/browser/${entry.taskId}/cdp` : undefined,
      screenUrl: entry.cdpPort ? `/browser/${entry.taskId}/screencast` : undefined,
    } satisfies Partial<SandboxView>
  })

  /** Cheap activity ping for callers that talk to a container on their own. */
  app.post<{ Params: { taskId: string }; Body?: { tier?: Tier } }>('/touch/:taskId', async (request, reply) => {
    const found = pool.find(request.params.taskId, request.body?.tier)
    if (!found) return fail('not_found', 'no sandbox for task', 404, reply)
    await pool.touch(found.taskId, found.tier)
    return { ok: true, state: found.state }
  })

  app.get<{ Params: { taskId: string } }>('/preview/:taskId', async (request, reply) => {
    const entry = pool.find(request.params.taskId)
    if (!entry?.previewPort || !entry.host) return fail('not_found', 'no preview upstream', 404, reply)
    return { upstream: `${entry.host}:${entry.previewPort}` }
  })

  /**
   * Connector MCP servers: one long-lived stdin/stdout process. The process
   * output is pulled by GET (NDJSON), input is pushed by POST so tokens stay
   * in a body, never in a URL.
   */
  interface StdioCall {
    handle: ExecHandle
    host: string
    taskId: string
    sink?: (frame: Record<string, unknown>) => void
    pending: Record<string, unknown>[]
    closed: boolean
  }
  const stdio = new Map<string, StdioCall>()

  app.post<{ Body: { taskId: string; userId: string; projectId?: string } }>('/mcp/ensure', async (request, reply) => {
    try {
      return await pool.ensure(request.body.taskId, request.body.userId, request.body.projectId)
    } catch (error) {
      return mapError(error, reply)
    }
  })

  app.post<{
    Body: {
      taskId: string
      userId: string
      command: string
      cwd?: string
      env?: Record<string, string>
      user?: number
      timeoutMs?: number
      projectId?: string
    }
  }>('/mcp/open', async (request, reply) => {
    const body = request.body
    const timeoutMs = Math.min(Math.max(body.timeoutMs ?? 6 * 3_600_000, 10_000), 24 * 3_600_000)
    const id = randomUUID()
    const call: StdioCall = { handle: undefined as unknown as ExecHandle, host: '', taskId: body.taskId, pending: [], closed: false }
    const push = (frame: Record<string, unknown>): void => {
      if (call.sink) call.sink(frame)
      else call.pending.push(frame)
    }
    try {
      const opened = await pool.openStdio(body.taskId, body.userId, {
        command: body.command,
        cwd: body.cwd,
        env: body.env,
        user: body.user,
        timeoutMs,
        projectId: body.projectId,
        onChunk: (stream, chunk) => push({ stream, chunk }),
      })
      call.handle = opened.handle
      call.host = opened.host
      stdio.set(id, call)
      opened.handle.outcome
        .then((outcome) => push({ end: { exitCode: outcome.exitCode, timedOut: outcome.timedOut } }))
        .catch((error: unknown) => push({ end: { exitCode: 1, error: error instanceof Error ? error.message : String(error) } }))
        .finally(() => {
          call.closed = true
          setTimeout(() => stdio.delete(id), 60_000).unref()
        })
      return { id, host: opened.host }
    } catch (error) {
      return mapError(error, reply)
    }
  })

  app.get<{ Params: { id: string } }>('/mcp/:id/out', async (request, reply) => {
    const call = stdio.get(request.params.id)
    if (!call) return fail('not_found', 'unknown stdio call', 404, reply)
    reply.hijack()
    reply.raw.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-cache, no-transform' })
    const write = (frame: Record<string, unknown>): void => {
      reply.raw.write(`${JSON.stringify(frame)}\n`)
    }
    for (const frame of call.pending.splice(0)) write(frame)
    call.sink = write
    const keepalive = setInterval(() => reply.raw.write('\n'), 10_000)
    keepalive.unref()
    reply.raw.on('close', () => {
      clearInterval(keepalive)
      if (call.sink === write) call.sink = undefined
    })
  })

  app.post<{ Params: { id: string }; Body: string }>('/mcp/:id/in', async (request, reply) => {
    const call = stdio.get(request.params.id)
    if (!call || call.closed) return fail('not_found', 'stdio call is gone', 404, reply)
    if (typeof request.body === 'string' && request.body !== '') call.handle.write(request.body)
    void pool.touch(call.taskId, 'L1').catch(() => undefined)
    return { ok: true }
  })

  app.delete<{ Params: { id: string } }>('/mcp/:id', async (request, reply) => {
    const call = stdio.get(request.params.id)
    if (!call) return fail('not_found', 'unknown stdio call', 404, reply)
    call.handle.kill()
    return { ok: true }
  })

  app.post('/egress/reload', async () => ({ ok: await pool.reloadEgress() }))

  app.post<{ Body: { callId: string } }>('/cancel', async (request, reply) => {
    const controller = calls.get(request.body.callId)
    if (!controller) return fail('not_found', 'unknown callId', 404, reply)
    controller.abort()
    return { ok: true }
  })

  app.post<{
    Body: {
      taskId: string
      userId: string
      callId: string
      command: string
      cwd?: string
      env?: Record<string, string>
      user?: number
      timeoutMs?: number
      tier?: 'L0' | 'L1' | 'L2' | 'auto'
      projectId?: string
      stream?: boolean
    }
  }>('/exec', async (request, reply) => {
    const body = request.body
    const callId = body.callId
    const controller = new AbortController()
    calls.set(callId, controller)
    const finish = (): void => {
      calls.delete(callId)
    }
    const timeoutMs = Math.min(Math.max(body.timeoutMs ?? 60_000, 1_000), 600_000)
    const predicted = body.tier && body.tier !== 'auto' ? body.tier : (pool.find(body.taskId)?.tier ?? classify(body.command).tier)
    let timedOut = false
    const deadline = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    deadline.unref()
    const options = {
      cwd: await pool.fixCwd(body.userId, body.taskId, body.cwd),
      env: body.env,
      user: body.user,
      timeoutMs,
      signal: controller.signal,
      ...(body.projectId ? { projectId: body.projectId } : {}),
    }

    if (!body.stream) {
      try {
        const outcome = await pool.exec(body.taskId, body.userId, body.tier ?? 'auto', body.command, options)
        const result: ExecResult = { callId, ...outcome }
        return result
      } catch (error) {
        if (error instanceof ExecCancelled && timedOut) {
          const result: ExecResult = { callId, exitCode: 124, stdout: '', stderr: '', truncated: false, timedOut: true, tier: predicted }
          return result
        }
        return mapError(error, reply)
      } finally {
        clearTimeout(deadline)
        finish()
      }
    }

    reply.hijack()
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    const send = (event: ExecStreamEvent): void => {
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`)
    }
    const keepalive = setInterval(() => reply.raw.write(': keepalive\n\n'), KEEPALIVE_MS)
    keepalive.unref()
    reply.raw.on('close', () => {
      clearInterval(keepalive)
      controller.abort()
      finish()
    })
    try {
      send({ type: 'start', callId, tier: predicted })
      const first = await pool.exec(body.taskId, body.userId, body.tier ?? 'auto', body.command, {
        ...options,
        onChunk: (stream, chunk) => send({ type: 'chunk', callId, stream, chunk }),
      })
      send({ type: 'end', callId, exitCode: first.exitCode, truncated: first.truncated, timedOut: first.timedOut, tier: first.tier })
      reply.raw.end()
    } catch (error) {
      const code = timedOut ? 'timeout' : error instanceof ExecCancelled ? 'cancelled' : 'internal'
      reply.raw.write(`event: error\ndata: ${JSON.stringify({ code, message: error instanceof Error ? error.message : String(error) })}\n\n`)
      reply.raw.end()
    } finally {
      clearInterval(keepalive)
      clearTimeout(deadline)
      finish()
    }
  })

  /**
   * CDP relay. Callers get a URL on this daemon instead of the container's
   * port; the daemon unpauses the sandbox, holds it while the socket is open
   * and rewrites `webSocketDebuggerUrl` so Playwright stays on the relay too.
   */
  const relayCdp = async (
    request: FastifyRequest<{ Params: { taskId: string; '*': string } }>,
    reply: FastifyReply,
  ): Promise<unknown> => {
    const found = pool.find(request.params.taskId, 'L2')
    if (!found?.cdpPort || !found.host) return fail('not_found', 'no browser sandbox', 404, reply)
    const port = found.cdpPort
    const cdpHost = found.host
    const entry = await pool.holdCdp(request.params.taskId).catch(() => null)
    if (!entry) return fail('not_found', 'sandbox is gone', 404, reply)
    try {
      const body = request.method === 'GET' || request.body === undefined
        ? undefined
        : typeof request.body === 'string' ? request.body : JSON.stringify(request.body)
      const upstream = await fetch(`http://${cdpHost}:${port}/${request.params['*']}`, {
        method: request.method,
        headers: {
          'content-type': String(request.headers['content-type'] ?? 'application/json'),
          accept: '*/*',
          'accept-encoding': 'identity',
        },
        body,
        signal: AbortSignal.timeout(10_000),
      })
      const text = await upstream.text()
      return reply
        .code(upstream.status)
        .header('content-type', upstream.headers.get('content-type') ?? 'application/json')
        .send(text.replaceAll(`${cdpHost}:${port}`, `127.0.0.1:${config.port}/browser/${request.params.taskId}/cdp`))
    } catch (error) {
      return fail('upstream', error instanceof Error ? error.message : String(error), 502, reply)
    } finally {
      pool.releaseCdp(entry)
    }
  }

  // @fastify/websocket only takes a wsHandler on GET, so the other CDP verbs
  // (PUT /json/new) ride a plain route.
  app.route<{ Params: { taskId: string; '*': string } }>({
    method: ['POST', 'PUT', 'DELETE'],
    url: '/browser/:taskId/cdp/*',
    handler: relayCdp,
  })

  app.register(async (wsapp) => {
  wsapp.route<{ Params: { taskId: string; '*': string } }>({
    method: 'GET',
    url: '/browser/:taskId/cdp/*',
    handler: relayCdp,
    wsHandler: async (socket, request) => {
      const found = pool.find(request.params.taskId, 'L2')
      if (!found?.cdpPort || !found.host) {
        socket.close(1011, 'no browser sandbox')
        return
      }
      const entry = await pool.holdCdp(request.params.taskId).catch(() => null)
      if (!entry) {
        socket.close(1011, 'sandbox is gone')
        return
      }
      const upstream = new WebSocket(`ws://${found.host}:${found.cdpPort}/${request.params['*']}`)
      let closed = false
      const release = (): void => {
        if (closed) return
        closed = true
        pool.releaseCdp(entry)
        if (socket.readyState === WebSocket.OPEN) socket.close(1011, 'relay closed')
        if (upstream.readyState === WebSocket.OPEN) upstream.close()
      }
      const early: [Buffer | ArrayBuffer | Buffer[], boolean][] = []
      socket.on('message', (data, isBinary) => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary })
        else early.push([data as Buffer, isBinary])
      })
      upstream.on('open', () => {
        for (const [data, isBinary] of early.splice(0)) upstream.send(data, { binary: isBinary })
      })
      upstream.on('message', (data, isBinary) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(data, { binary: isBinary })
      })
      upstream.on('close', release)
      upstream.on('error', release)
      socket.on('close', release)
      socket.on('error', release)
    },
  })
  })

  type Quality = 'auto' | 'high' | 'smooth'
  interface ScreencastTier {
    quality: number
    maxWidth: number
    maxHeight: number
    /** Chromium-frame skip; screencast emits on change, so this only caps the rate. */
    everyNthFrame: number
  }

  // Two fixed tiers so the UI can offer 高清 / 流畅; auto switches between them
  // on socket backlog. Software JPEG at this size is cheap enough on the host.
  const SCREENCAST_TIERS: Record<'high' | 'smooth', ScreencastTier> = {
    high: { quality: 75, maxWidth: 1280, maxHeight: 800, everyNthFrame: 2 },
    smooth: { quality: 45, maxWidth: 960, maxHeight: 600, everyNthFrame: 4 },
  }

  const findPage = async (host: string, cdpPort: number): Promise<{ webSocketDebuggerUrl: string; url?: string } | null> => {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 200))
      const targets = (await fetch(`http://${host}:${cdpPort}/json/list`)
        .then((response) => response.json())
        .catch(() => null)) as { type?: string; webSocketDebuggerUrl?: string; url?: string }[] | null
      const page = targets?.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
      if (page?.webSocketDebuggerUrl) return page as { webSocketDebuggerUrl: string; url?: string }
    }
    return null
  }

  /** Holds the sandbox open for the socket's lifetime and opens its page CDP. */
  const openPage = async (taskId: string): Promise<{ cdp: WebSocket; release: () => void } | null> => {
    const found = pool.find(taskId, 'L2') ?? pool.find(taskId)
    if (!found?.cdpPort || !found.host) return null
    const entry = await pool.holdCdp(found.taskId, found.tier).catch(() => found)
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      pool.releaseCdp(entry)
    }
    const page = await findPage(found.host, found.cdpPort)
    if (!page) {
      release()
      return null
    }
    // Chromium announces its own loopback port; the page lives on the sandbox IP.
    const target = new URL(page.webSocketDebuggerUrl)
    target.hostname = found.host
    target.port = String(found.cdpPort)
    return { cdp: new WebSocket(target), release }
  }

  /**
   * CDP screencast relay: one Chromium page per viewer. JPEG frames are binary
   * messages; quality/meta are JSON text messages. `auto` drops to `smooth` when
   * the socket backs up and returns to `high` after it drains. ACKs go straight
   * back to Chromium so encoding keeps up with the browser, not the network.
   */
  app.register(async (wsapp) => {
  wsapp.get<{ Params: { taskId: string } }>('/browser/:taskId/screencast', { websocket: true }, async (socket, request) => {
    let release: (() => void) | undefined
    try {
    const opened = await openPage(request.params.taskId)
    if (!opened) {
      socket.close(1011, 'no browser page')
      return
    }
    release = opened.release
    const cdp = opened.cdp
    const query = (request.query as { quality?: string } | undefined)?.quality
    const requested: Quality = query === 'high' || query === 'smooth' ? query : 'auto'
    let mode: Quality = requested
    let current: 'high' | 'smooth' = requested === 'smooth' ? 'smooth' : 'high'
    let calm = 0
    let low = 0
    let plenty = 0
    let byps = 0
    let nextId = 1
    let lastUrl = ''

    const send = (message: unknown): void => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
    }
    const configure = (): void => {
      const tier = SCREENCAST_TIERS[current]
      cdp.send(JSON.stringify({
        id: nextId++,
        method: 'Page.startScreencast',
        params: { format: 'jpeg', quality: tier.quality, maxWidth: tier.maxWidth, maxHeight: tier.maxHeight, everyNthFrame: tier.everyNthFrame },
      }))
      send({ type: 'quality', value: current, auto: mode === 'auto' })
    }
    const slow = (): void => {
      current = 'smooth'
      calm = 0
      plenty = 0
      configure()
    }
    const checkBacklog = (): void => {
      if (mode !== 'auto') return
      // The client measures what it really receives; the socket backlog catches
      // a stall before the next report. Either one is enough to drop a tier.
      if (byps > 0 && byps < 250_000) low += 1
      else low = 0
      if (byps > 800_000) plenty += 1
      else plenty = 0
      if ((socket.bufferedAmount > 768 * 1024 || low >= 2) && current !== 'smooth') {
        slow()
        return
      }
      if (current === 'smooth') {
        const drain = socket.bufferedAmount < 48 * 1024
        calm = drain && plenty >= 3 ? calm + 1 : 0
        if (calm >= 2) {
          current = 'high'
          calm = 0
          configure()
        }
      }
    }
    const backlogTimer = setInterval(checkBacklog, 1_500)
    backlogTimer.unref()

    cdp.on('open', () => {
      cdp.send(JSON.stringify({ id: nextId++, method: 'Page.enable' }))
      configure()
    })
    let frameId = 1_000_000
    cdp.on('message', (data) => {
      const message = JSON.parse(data.toString()) as {
        method?: string
        result?: { result?: { value?: unknown } }
        params?: { data?: string; sessionId?: number }
      }
      if (message.method === 'Page.screencastFrame' && message.params?.data) {
        if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 2 * 1024 * 1024) {
          socket.send(Buffer.from(message.params.data, 'base64'))
        }
        if (message.params.sessionId !== undefined) {
          cdp.send(JSON.stringify({ id: frameId++, method: 'Page.screencastFrameAck', params: { sessionId: message.params.sessionId } }))
        }
        return
      }
      const url = message.result?.result?.value
      if (typeof url === 'string' && url !== lastUrl) {
        lastUrl = url
        send({ type: 'meta', url })
      }
    })
    const urlTimer = setInterval(() => {
      if (cdp.readyState === WebSocket.OPEN) {
        cdp.send(JSON.stringify({ id: nextId++, method: 'Runtime.evaluate', params: { expression: 'location.href', returnByValue: true } }))
      }
    }, 1_000)
    urlTimer.unref()

    const setMode = (value: unknown): void => {
      if (value !== 'auto' && value !== 'high' && value !== 'smooth') return
      mode = value
      current = value === 'smooth' ? 'smooth' : 'high'
      calm = 0
      low = 0
      plenty = 0
      configure()
    }
    socket.on('message', (data) => {
      try {
        const message = JSON.parse(data.toString()) as { type?: string; value?: unknown; byps?: unknown }
        if (message.type === 'quality') setMode(message.value)
        if (message.type === 'bandwidth' && typeof message.byps === 'number' && Number.isFinite(message.byps)) {
          byps = Math.max(0, message.byps)
        }
      } catch {
        // Ignore malformed control messages.
      }
    })
    cdp.on('close', () => socket.close(1000, 'browser closed'))
    cdp.on('error', () => socket.close(1011, 'cdp error'))
    socket.on('close', () => {
      clearInterval(backlogTimer)
      clearInterval(urlTimer)
      release?.()
      if (cdp.readyState === WebSocket.OPEN) cdp.send(JSON.stringify({ id: frameId + 1, method: 'Page.stopScreencast' }))
      cdp.close()
    })
    } catch (error) {
      release?.()
      app.log.warn({ error }, 'screencast failed')
      socket.close(1011, 'screencast failed')
    }
  })

  /**
   * Input relay, deliberately separate from the screencast socket so a backed-up
   * video stream cannot delay clicks and keys. Coordinates arrive in viewport
   * pixels; the client maps the scaled canvas back before sending.
   */
  wsapp.get<{ Params: { taskId: string } }>('/browser/:taskId/input', { websocket: true }, async (socket, request) => {
    let release: (() => void) | undefined
    try {
      const opened = await openPage(request.params.taskId)
      if (!opened) {
        socket.close(1011, 'no browser page')
        return
      }
      release = opened.release
      const cdp = opened.cdp
      let nextId = 1
      const send = (method: string, params: Record<string, unknown>): void => {
        if (cdp.readyState === WebSocket.OPEN) cdp.send(JSON.stringify({ id: nextId++, method, params }))
      }
      const number = (value: unknown, max: number): number => {
        const n = typeof value === 'number' ? value : Number(value)
        return Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0
      }
      cdp.on('open', () => send('Page.bringToFront', {}))
      cdp.on('close', () => socket.close(1000, 'browser closed'))
      cdp.on('error', () => socket.close(1011, 'cdp error'))
      socket.on('message', (data) => {
        let message: Record<string, unknown>
        try {
          message = JSON.parse(data.toString()) as Record<string, unknown>
        } catch {
          return
        }
        const type = message.type
        const x = number(message.x, 10_000)
        const y = number(message.y, 10_000)
        switch (type) {
          case 'mouse':
            if (message.event !== 'move' && message.event !== 'down' && message.event !== 'up') return
            send('Input.dispatchMouseEvent', {
              type: message.event === 'move' ? 'mouseMoved' : message.event === 'down' ? 'mousePressed' : 'mouseReleased',
              x,
              y,
              button: message.event === 'move' ? 'none' : 'left',
              buttons: message.event === 'up' ? 0 : 1,
              clickCount: message.event === 'move' ? 0 : 1,
            })
            return
          case 'wheel':
            send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x,
              y,
              deltaX: number(message.deltaX, 10_000),
              deltaY: number(message.deltaY, 10_000),
            })
            return
          case 'touch': {
            const event = message.event === 'start' ? 'touchStart' : message.event === 'move' ? 'touchMove' : 'touchEnd'
            send('Input.dispatchTouchEvent', {
              type: event,
              touchPoints: event === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }],
            })
            return
          }
          case 'key': {
            const key = typeof message.key === 'string' ? message.key.slice(0, 32) : ''
            if (key === '') return
            const code = typeof message.code === 'string' ? message.code.slice(0, 32) : key
            const keyCode = typeof message.keyCode === 'number' ? message.keyCode : 0
            const modifiers = typeof message.modifiers === 'number' ? message.modifiers & 15 : 0
            const down = message.event === 'down'
            send('Input.dispatchKeyEvent', {
              type: down ? (message.text ? 'keyDown' : 'rawKeyDown') : 'keyUp',
              key,
              code,
              windowsVirtualKeyCode: keyCode,
              nativeVirtualKeyCode: keyCode,
              modifiers,
              ...(down && typeof message.text === 'string' && message.text !== '' ? { text: message.text.slice(0, 32) } : {}),
            })
            return
          }
          case 'text':
            if (typeof message.text === 'string' && message.text !== '') send('Input.insertText', { text: message.text.slice(0, 4_000) })
            return
        }
      })
      socket.on('close', () => {
        release?.()
        cdp.close()
      })
    } catch (error) {
      release?.()
      app.log.warn({ error }, 'input relay failed')
      socket.close(1011, 'input relay failed')
    }
  })

  /** Current page URL for the takeover handover note and the address bar. */
  app.get<{ Params: { taskId: string } }>('/browser/:taskId/state', async (request, reply) => {
    const found = pool.find(request.params.taskId, 'L2')
    if (!found?.cdpPort || !found.host) return fail('not_found', 'no browser sandbox', 404, reply)
    const entry = await pool.holdCdp(found.taskId).catch(() => null)
    if (!entry?.cdpPort) return fail('not_found', 'sandbox is gone', 404, reply)
    try {
      const page = await findPage(found.host, found.cdpPort)
      return { url: page?.url ?? '' }
    } finally {
      pool.releaseCdp(entry)
    }
  })
  })


  return app
}
