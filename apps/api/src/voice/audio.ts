import { VoiceError } from './types.js'

/** DeepSeek's documented file ceiling. */
export const MAX_VOICE_BYTES = 8 * 1024 * 1024
const WAV_RATES = new Set([8_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000])
const OGG_RATE = 48_000
const OGG_PAGE = 27

export type AudioFormat = 'wav' | 'ogg'

export interface AudioInfo {
  format: AudioFormat
  durationMs: number
}

function ascii(bytes: Buffer, from: number, length: number): string {
  return bytes.toString('latin1', from, from + length)
}

function tooLong(maxSeconds: number): VoiceError {
  return new VoiceError(400, 'audio_too_long', `一段最多 ${maxSeconds} 秒，分两段说吧`)
}

interface WavParts {
  dataStart: number
  dataSize: number
  blockAlign: number
  rate: number
}

function wavParts(bytes: Buffer): WavParts {
  if (bytes.length < 12 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') {
    throw new VoiceError(400, 'invalid_audio', '这段不是 WAV 音频')
  }
  let offset = 12
  let format: { tag: number; channels: number; rate: number; blockAlign: number; byteRate: number; bits: number } | null = null
  while (offset + 8 <= bytes.length) {
    const id = ascii(bytes, offset, 4)
    const size = bytes.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      if (size < 16 || body + 16 > bytes.length) break
      format = {
        tag: bytes.readUInt16LE(body),
        channels: bytes.readUInt16LE(body + 2),
        rate: bytes.readUInt32LE(body + 4),
        byteRate: bytes.readUInt32LE(body + 8),
        blockAlign: bytes.readUInt16LE(body + 12),
        bits: bytes.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      if (!format) break
      if (format.tag !== 1 || format.bits !== 16 || (format.channels !== 1 && format.channels !== 2)) {
        throw new VoiceError(400, 'invalid_audio', '只收 16 位单声道或双声道 PCM WAV')
      }
      if (!WAV_RATES.has(format.rate) || format.blockAlign !== format.channels * 2 || format.byteRate !== format.rate * format.blockAlign) {
        throw new VoiceError(400, 'invalid_audio', 'WAV 的采样率或字节率不对')
      }
      const dataSize = Math.min(size, bytes.length - body)
      return { dataStart: body, dataSize, blockAlign: format.blockAlign, rate: format.rate }
    }
    offset = body + size + (size & 1)
  }
  throw new VoiceError(400, 'invalid_audio', 'WAV 缺少格式或音频数据')
}

function wavInfo(bytes: Buffer, maxSeconds: number): AudioInfo {
  const parts = wavParts(bytes)
  const durationMs = (parts.dataSize / (parts.rate * parts.blockAlign)) * 1_000
  if (parts.dataSize < parts.blockAlign) throw new VoiceError(400, 'invalid_audio', '录音里没有声音')
  if (durationMs > maxSeconds * 1_000 + 50) throw tooLong(maxSeconds)
  return { format: 'wav', durationMs }
}

/** Cuts PCM into pieces DeepSeek accepts, repeating `overlapSeconds` at the seam. */
export function splitWav(bytes: Buffer, maxSeconds: number, overlapSeconds = 2): Buffer[] {
  const parts = wavParts(bytes)
  const frames = Math.floor((parts.rate * maxSeconds) / 1) * parts.blockAlign
  const overlap = Math.floor((parts.rate * overlapSeconds) / 1) * parts.blockAlign
  if (parts.dataSize <= frames) return [bytes]
  const slices: Buffer[] = []
  for (let start = 0; start < parts.dataSize; start += frames - overlap) {
    const end = Math.min(parts.dataSize, start + frames)
    const size = end - start
    const header = Buffer.from(bytes.subarray(0, parts.dataStart))
    header.writeUInt32LE(header.length - 8 + size, 4)
    header.writeUInt32LE(size, parts.dataStart - 4)
    slices.push(Buffer.concat([header, bytes.subarray(parts.dataStart + start, parts.dataStart + end)]))
    if (end === parts.dataSize) break
  }
  return slices
}

/** Last granule position of a well-formed Ogg Opus stream, minus pre-skip. */
function oggInfo(bytes: Buffer, maxSeconds: number): AudioInfo {
  if (bytes.length < OGG_PAGE || ascii(bytes, 0, 4) !== 'OggS') {
    throw new VoiceError(400, 'invalid_audio', '这段不是 Ogg Opus 音频')
  }
  let offset = 0
  let channels = 0
  let preskip = 0
  let granule = -1
  while (offset + OGG_PAGE <= bytes.length) {
    if (ascii(bytes, offset, 4) !== 'OggS') throw new VoiceError(400, 'invalid_audio', 'Ogg 分页坏了')
    const segments = bytes[offset + 26]!
    const table = offset + OGG_PAGE
    if (table + segments > bytes.length) break
    let bodySize = 0
    for (let i = 0; i < segments; i += 1) bodySize += bytes[table + i]!
    const body = table + segments
    const position = bytes.readBigInt64LE(offset + 6)
    if (position > 0n) granule = Number(position)
    if (offset === 0) {
      if (ascii(bytes, body, 8) !== 'OpusHead') throw new VoiceError(400, 'invalid_audio', 'Ogg 里没有 Opus 头')
      channels = bytes[body + 9]!
      preskip = bytes.readUInt16LE(body + 10)
    }
    offset = body + bodySize
  }
  if (channels < 1 || channels > 2) throw new VoiceError(400, 'invalid_audio', '只收单声道或双声道音频')
  if (granule < 0) throw new VoiceError(400, 'invalid_audio', 'Ogg 里没有时长')
  const durationMs = Math.max(0, (granule - preskip) / OGG_RATE * 1_000)
  if (durationMs > maxSeconds * 1_000 + 50) throw tooLong(maxSeconds)
  return { format: 'ogg', durationMs }
}

/** Checks what DeepSeek accepts and returns the length before any upload. */
export function inspectAudio(bytes: Buffer, maxSeconds: number): AudioInfo {
  if (bytes.length === 0) throw new VoiceError(400, 'invalid_audio', '没收到录音')
  if (bytes.length > MAX_VOICE_BYTES) throw new VoiceError(413, 'audio_too_large', '录音超过 8 MB，分两段说吧')
  const head = ascii(bytes, 0, 4)
  if (head === 'RIFF') return wavInfo(bytes, maxSeconds)
  if (head === 'OggS') return oggInfo(bytes, maxSeconds)
  throw new VoiceError(400, 'invalid_audio', '只收 WAV 或 Ogg Opus 音频')
}
