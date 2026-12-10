import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import type { MultipartFile } from '@fastify/multipart'

import type { SessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'
import { MAX_VOICE_BYTES } from './audio.js'
import { SCENES, type Scene } from './polish.js'
import type { VoiceService } from './service.js'
import { VoiceError } from './types.js'

export interface VoiceRouteOptions {
  voice: VoiceService
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
}

/** Form fields travel before the file, so the parser has them by the time `file()` resolves. */
function field(file: MultipartFile, name: string): string {
  const part = file.fields[name]
  const one = Array.isArray(part) ? part[0] : part
  if (one?.type !== 'field') return ''
  if (one.valueTruncated) throw new HttpError(400, 'invalid_input', `${name} 太长，分两次改吧`)
  return typeof one.value === 'string' ? one.value.trim() : ''
}

function sceneOf(raw: string): Scene {
  return (SCENES as readonly string[]).includes(raw) ? (raw as Scene) : 'main_chat'
}

/** Work should stop when the client goes, not when the upload finished. */
function lifetime(request: FastifyRequest, reply: FastifyReply): AbortSignal {
  const controller = new AbortController()
  if (request.signal.aborted || reply.raw.closed) controller.abort()
  reply.raw.once('close', () => controller.abort())
  return controller.signal
}

const LIVE_VOICE_BYTES = 1024 * 1024

async function readAudio(request: FastifyRequest, limit = MAX_VOICE_BYTES): Promise<{ bytes: Buffer; file: MultipartFile }> {
  let file
  try {
    file = await request.file({ limits: { files: 1, fileSize: limit, fields: 8, fieldSize: 16_384 } })
  } catch (error) {
    if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw new HttpError(413, 'audio_too_large', `录音超过 ${Math.round(limit / 1024 / 1024)} MB，分两段说吧`)
    throw new HttpError(400, 'invalid_audio', '要用 multipart 的 file 字段传音频')
  }
  if (!file) throw new HttpError(400, 'invalid_audio', '没收到录音')
  if (file.fieldname !== 'file') throw new HttpError(400, 'invalid_audio', '音频要放在 file 字段里')
  let bytes: Buffer
  try {
    bytes = await file.toBuffer()
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code === 'FST_REQ_FILE_TOO_LARGE' || file.file.truncated) throw new HttpError(413, 'audio_too_large', `录音超过 ${Math.round(limit / 1024 / 1024)} MB，分两段说吧`)
    throw error
  }
  if (file.file.truncated || bytes.length > limit) throw new HttpError(413, 'audio_too_large', `录音超过 ${Math.round(limit / 1024 / 1024)} MB，分两段说吧`)
  return { bytes, file }
}

export const voiceRoutes: FastifyPluginAsync<VoiceRouteOptions> = async (app, options) => {
  app.post('/voice/transcribe', async (request, reply) => {
    const user = options.resolveUser(request)
    if (!user) throw new HttpError(401, 'unauthorized', '登录后才能用')
    if (!options.voice.enabled) throw new HttpError(404, 'voice_disabled', '语音输入还没开通')
    request.log.info({ voice: 'transcribe' }, 'voice')
    const { bytes, file } = await readAudio(request)
    const scene = sceneOf(field(file, 'scene'))

    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, SSE_HEADERS)
    const send = (event: string, data: unknown): void => {
      if (!raw.writableEnded && !raw.destroyed) raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }
    try {
      const result = await options.voice.transcribe(user.id, bytes, scene, lifetime(request, reply), {
        beat: () => { if (!raw.writableEnded && !raw.destroyed) raw.write(': piece\n\n') },
        raw: (text) => send('raw', { text }),
        draft: (text) => send('delta', { text }),
      })
      send('done', { raw: result.raw, polished: result.polished, polishedOk: result.polishedOk })
    } catch (error) {
      const failure = error instanceof VoiceError
        ? error
        : new VoiceError(500, 'asr_failed', (error as Error).message || '识别失败')
      send('error', { status: failure.statusCode, code: failure.code, message: failure.message })
    } finally {
      if (!raw.writableEnded && !raw.destroyed) raw.end()
    }
  })

  app.post('/voice/live', async (request, reply) => {
    const user = options.resolveUser(request)
    if (!user) throw new HttpError(401, 'unauthorized', '登录后才能用')
    if (!options.voice.enabled) throw new HttpError(404, 'voice_disabled', '语音输入还没开通')
    const { bytes } = await readAudio(request, LIVE_VOICE_BYTES)
    return { text: await options.voice.live(user.id, bytes, lifetime(request, reply)) }
  })

  app.post('/voice/edit', async (request, reply) => {
    const user = options.resolveUser(request)
    if (!user) throw new HttpError(401, 'unauthorized', '登录后才能用')
    if (!options.voice.enabled) throw new HttpError(404, 'voice_disabled', '语音输入还没开通')
    const { bytes, file } = await readAudio(request)
    const selected = field(file, 'selected')
    if ([...selected].length < 2) throw new HttpError(400, 'edit_too_short', '选中的字太少了')
    return options.voice.edit(
      user.id,
      bytes,
      { selected, scene: sceneOf(field(file, 'scene')) },
      lifetime(request, reply),
    )
  })
}
