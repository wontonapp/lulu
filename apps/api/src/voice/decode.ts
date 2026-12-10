import { spawn } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { inspectAudio, type AudioInfo } from './audio.js'
import { VoiceError } from './types.js'

export type DecodedAudio = AudioInfo & { bytes: Buffer }

interface DecodeOptions {
  ffmpegPath: string
  silkDecoderPath: string
  maxSeconds: number
}

function run(file: string, args: string[], timeoutMs: number): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const child = spawn(file, args, { stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    if (stderr.length < 4_000) stderr += chunk
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
  child.on('error', (error) => {
    clearTimeout(timer)
    reject(error)
  })
  child.on('close', (code) => {
    clearTimeout(timer)
    if (code === 0) resolve()
    else reject(new VoiceError(400, 'voice_decode_failed', `语音解不开${stderr.trim() === '' ? '' : `：${stderr.trim().slice(-160)}`}`))
  })
  return promise
}

/** Any Ogg Opus stream to the 16 kHz WAV DeepSeek accepts. */
export async function decodeOggToWav(bytes: Buffer, options: DecodeOptions): Promise<DecodedAudio> {
  if (bytes.subarray(0, 4).toString('latin1') !== 'OggS') throw new VoiceError(400, 'invalid_audio', '这段不是 Ogg 音频')
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-voice-'))
  try {
    const input = path.join(dir, 'voice.ogg')
    const wav = path.join(dir, 'voice.wav')
    await writeFile(input, bytes, { mode: 0o600 })
    await chmod(input, 0o600)
    await run(options.ffmpegPath, ['-v', 'error', '-y', '-i', input, '-ar', '16000', '-ac', '1', '-f', 'wav', wav], 60_000)
    const decoded = await readFile(wav)
    return { bytes: decoded, ...inspectAudio(decoded, options.maxSeconds) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * AMR or SILK v3 to the 16 kHz WAV DeepSeek accepts. Both formats come from
 * WeChat; a web upload already is WAV and skips this.
 */
export async function decodeWechatAudio(bytes: Buffer, options: DecodeOptions): Promise<DecodedAudio> {
  const silk = bytes.length >= 10 && (bytes[0] === 0x02 ? bytes.subarray(1, 10).toString('latin1') === '#!SILK_V3' : bytes.subarray(0, 9).toString('latin1') === '#!SILK_V3')
  const amr = bytes.subarray(0, 6).toString('latin1') === '#!AMR\n' || bytes.subarray(0, 5).toString('latin1') === '#!AMR'
  if (!silk && !amr) throw new VoiceError(400, 'invalid_audio', '微信语音的格式不认识')
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-voice-'))
  try {
    const input = path.join(dir, silk ? 'voice.silk' : 'voice.amr')
    const pcm = path.join(dir, 'voice.pcm')
    const wav = path.join(dir, 'voice.wav')
    await writeFile(input, bytes, { mode: 0o600 })
    await chmod(input, 0o600)
    if (silk) {
      try {
        await run(options.silkDecoderPath, [input, pcm], 30_000)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new VoiceError(503, 'voice_decode_failed', '服务器上没有 SILK 解码器')
        }
        throw error
      }
      await run(options.ffmpegPath, ['-v', 'error', '-y', '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', pcm, '-ar', '16000', '-ac', '1', '-f', 'wav', wav], 30_000)
    } else {
      await run(options.ffmpegPath, ['-v', 'error', '-y', '-i', input, '-ar', '16000', '-ac', '1', '-f', 'wav', wav], 30_000)
    }
    const decoded = await readFile(wav)
    return { bytes: decoded, ...inspectAudio(decoded, options.maxSeconds) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
