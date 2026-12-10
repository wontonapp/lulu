export const VOICE_RATE = 16_000

/** Linear interpolation to the only rate DeepSeek accepts from us. */
export function resampleTo16k(input: Float32Array, sourceRate: number): Float32Array {
  if (sourceRate === VOICE_RATE) return input.slice()
  if (sourceRate <= 0) throw new Error('source sample rate must be positive')
  const frames = Math.max(1, Math.round((input.length * VOICE_RATE) / sourceRate))
  const output = new Float32Array(frames)
  const step = sourceRate / VOICE_RATE
  for (let i = 0; i < frames; i += 1) {
    const at = i * step
    const low = Math.floor(at)
    const high = Math.min(input.length - 1, low + 1)
    const fraction = at - low
    output[i] = (input[low] ?? 0) * (1 - fraction) + (input[high] ?? 0) * fraction
  }
  return output
}

/** Mono 16-bit PCM WAV; samples outside [-1, 1] clip. */
export function encodeWav(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const ascii = (at: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(at + i, text.charCodeAt(i))
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, VOICE_RATE, true)
  view.setUint32(28, VOICE_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i] ?? 0))
    view.setInt16(44 + i * 2, Math.round(value * 0x7fff), true)
  }
  return bytes
}

/** WAV bytes as a Blob for the multipart upload. */
export function wavBlob(samples: Float32Array): Blob {
  return new Blob([new Uint8Array(encodeWav(samples))], { type: 'audio/wav' })
}
