/**
 * Adaptive head/tail trim from Parler's recorder: 30 ms frames, the 10th
 * percentile as the noise floor, and three times that (clamped) as speech.
 */
const FRAME_MS = 30
const PAD_MS = 120
export const SPEECH_MIN_MS = 240

export interface TrimmedAudio {
  samples: Float32Array
  speechMs: number
}

export function trimSilence(samples: Float32Array, rate: number): TrimmedAudio {
  const frame = Math.max(1, Math.round((rate * FRAME_MS) / 1_000))
  const rms: number[] = []
  for (let at = 0; at < samples.length; at += frame) {
    let sum = 0
    const end = Math.min(samples.length, at + frame)
    for (let index = at; index < end; index += 1) sum += samples[index]! * samples[index]!
    rms.push(Math.sqrt(sum / (end - at)))
  }
  if (rms.length === 0) return { samples: samples.slice(0), speechMs: 0 }
  const floor = [...rms].sort((left, right) => left - right)[Math.floor(rms.length * 0.1)] ?? 0
  const threshold = Math.min(0.02, Math.max(0.006, floor * 3))
  let first = rms.findIndex((value) => value > threshold)
  if (first === -1) return { samples: new Float32Array(), speechMs: 0 }
  let last = rms.length - 1
  while (last > first && rms[last]! <= threshold) last -= 1
  let sounding = 0
  for (let index = first; index <= last; index += 1) if (rms[index]! > threshold) sounding += 1
  const speechMs = sounding * FRAME_MS
  const pad = Math.round((rate * PAD_MS) / 1_000)
  return {
    samples: samples.slice(Math.max(0, first * frame - pad), Math.min(samples.length, (last + 1) * frame + pad)),
    speechMs,
  }
}
