import type Docker from 'dockerode'

/** Docker's multiplexed stream header: 1 byte stream, 3 padding, 4 bytes size. */
const HEADER = 8
const STDOUT = 1
const STDERR = 2

export interface ExecOptions {
  cwd?: string
  env?: Record<string, string>
  timeoutMs: number
  maxBytes: number
  signal?: AbortSignal
  onChunk?: (stream: 'stdout' | 'stderr', chunk: string) => void
  /** Numeric uid inside the container; the default is the image user. */
  user?: number
  /** Keep stdin open so the caller can feed a long-lived process. */
  stdin?: boolean
}

export interface ExecOutcome {
  exitCode: number
  stdout: string
  stderr: string
  truncated: boolean
  timedOut: boolean
}

export interface ExecHandle {
  write(chunk: string): void
  end(): void
  kill(): void
  outcome: Promise<ExecOutcome>
}

export class ExecCancelled extends Error {
  constructor() {
    super('cancelled')
  }
}

/**
 * Runs one shell line in the container under its own session, so a cancel or
 * a timeout reaches every process it started (`kill -TERM -<pgid>`), not just
 * the shell. Output is bounded; past the cap bytes are dropped but the stream
 * keeps draining, so the child never blocks on a full pipe.
 */
export class ContainerExec {
  readonly #docker: Docker

  constructor(docker: Docker) {
    this.#docker = docker
  }

  async open(containerId: string, command: string, opts: ExecOptions): Promise<ExecHandle> {
    const pidFile = `/tmp/.exec-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6)}.pid`
    const container = this.#docker.getContainer(containerId)
    const exec = await container.exec({
      Cmd: ['/usr/bin/setsid', '--wait', '/bin/bash', '-c', `echo $$ > ${pidFile}; umask 000; exec bash -c "$0"`, command],
      AttachStdout: true,
      AttachStderr: true,
      AttachStdin: opts.stdin === true,
      ...(opts.user === undefined ? {} : { User: String(opts.user) }),
      WorkingDir: opts.cwd && opts.cwd.startsWith('/') ? opts.cwd : '/workspace',
      Env: Object.entries(opts.env ?? {}).map(([key, value]) => `${key}=${value}`),
    })
    const stream = await exec.start({ hijack: true, stdin: opts.stdin === true })
    const out: Buffer[] = []
    const err: Buffer[] = []
    let outBytes = 0
    let errBytes = 0
    let truncated = false
    let timedOut = false
    let cancelled = false
    let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0)

    const kill = (): void => {
      void container
        .exec({
          Cmd: [
            '/bin/bash',
            '-c',
            `p=$(cat ${pidFile} 2>/dev/null); [ -n "$p" ] && kill -TERM -"$p" 2>/dev/null; sleep 0.4; [ -n "$p" ] && kill -KILL -"$p" 2>/dev/null; rm -f ${pidFile}`,
          ],
          AttachStdout: false,
          AttachStderr: false,
        })
        .then((handle) => handle.start({ hijack: true, stdin: false }))
        .then((s) => {
          s.resume()
        })
        .catch(() => undefined)
    }

    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, opts.timeoutMs)
    timer.unref()
    const onAbort = (): void => {
      cancelled = true
      kill()
    }
    opts.signal?.addEventListener('abort', onAbort)

    const take = (kind: number, data: Buffer): void => {
      const text = data.toString('utf8')
      if (kind === STDERR) {
        if (errBytes < opts.maxBytes) {
          err.push(data)
          errBytes += data.byteLength
        } else truncated = true
      } else {
        if (outBytes < opts.maxBytes) {
          out.push(data)
          outBytes += data.byteLength
        } else truncated = true
      }
      opts.onChunk?.(kind === STDERR ? 'stderr' : 'stdout', text)
    }

    const ended = Promise.withResolvers<void>()
    stream.on('data', (raw: Buffer) => {
      pending = pending.length === 0 ? raw : Buffer.concat([pending, raw])
      while (pending.byteLength >= HEADER) {
        const size = pending.readUInt32BE(4)
        if (pending.byteLength < HEADER + size) break
        const kind = pending[0] ?? STDOUT
        const body = pending.subarray(HEADER, HEADER + size)
        pending = pending.subarray(HEADER + size)
        take(kind, body)
      }
    })
    stream.on('error', (error: Error) => {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      ended.reject(error)
    })
    stream.on('end', () => {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      ended.resolve()
    })

    const outcome = (async (): Promise<ExecOutcome> => {
      await ended.promise
      if (pending.byteLength > 0) take(STDOUT, pending)
      if (cancelled) throw new ExecCancelled()
      const inspected = await exec.inspect()
      return {
        exitCode: inspected.ExitCode ?? (timedOut ? 124 : 137),
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        truncated,
        timedOut,
      }
    })()

    return {
      write: (chunk: string) => {
        stream.write(chunk)
      },
      end: () => {
        stream.end()
      },
      kill,
      outcome,
    }
  }

  async run(containerId: string, command: string, opts: ExecOptions): Promise<ExecOutcome> {
    const handle = await this.open(containerId, command, opts)
    return handle.outcome
  }

  /** One `true` exec tells a live container from a dead or paused one. */
  async probe(containerId: string): Promise<boolean> {
    try {
      const handle = await this.#docker.getContainer(containerId).exec({
        Cmd: ['/bin/true'],
        AttachStdout: true,
        AttachStderr: true,
      })
      const stream = await handle.start({ hijack: true, stdin: false })
      stream.resume()
      const ended = Promise.withResolvers<void>()
      const timer = setTimeout(() => ended.resolve(), 2_000)
      const settle = (): void => {
        clearTimeout(timer)
        ended.resolve()
      }
      stream.on('end', settle)
      stream.on('close', settle)
      stream.on('error', () => settle())
      await ended.promise
      const inspected = await handle.inspect()
      return inspected.ExitCode === 0
    } catch {
      return false
    }
  }
}
