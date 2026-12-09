import { describe, expect, it } from 'vitest'

import { trimSilence, SPEECH_MIN_MS } from '../src/lib/audio-trim'

const RATE = 16_000

function clip(parts: { seconds: number; amplitude: number }[]): Float32Array {
  const total = parts.reduce((sum, part) => sum + Math.round(part.seconds * RATE), 0)
  const samples = new Float32Array(total)
  let at = 0
  for (const part of parts) {
    const length = Math.round(part.seconds * RATE)
    for (let index = 0; index < length; index += 1) samples[at + index] = Math.sin((index / RATE) * 2 * Math.PI * 220) * part.amplitude
    at += length
  }
  return samples
}

describe('silence trim', () => {
  it('leaves nothing for a silent clip', () => {
    const result = trimSilence(new Float32Array(RATE), RATE)
    expect(result.speechMs).toBe(0)
    expect(result.samples).toHaveLength(0)
  })

  it('measures a too-short blip', () => {
    const result = trimSilence(clip([{ seconds: 0.5, amplitude: 0.001 }, { seconds: 0.15, amplitude: 0.3 }, { seconds: 0.5, amplitude: 0.001 }]), RATE)
    expect(result.speechMs).toBeGreaterThanOrEqual(120)
    expect(result.speechMs).toBeLessThan(SPEECH_MIN_MS)
  })

  it('cuts the quiet head and tail but keeps the sentence', () => {
    const samples = clip([{ seconds: 1, amplitude: 0.001 }, { seconds: 0.8, amplitude: 0.1 }, { seconds: 1, amplitude: 0.001 }])
    const result = trimSilence(samples, RATE)
    expect(result.speechMs).toBeGreaterThanOrEqual(750)
    expect(result.samples.length).toBeLessThan(samples.length)
    expect(result.samples.length).toBeGreaterThan(0.8 * RATE)
    expect(Math.max(...result.samples)).toBeGreaterThan(0.09)
  })

  it('counts only sounding frames, not the span between two blips', () => {
    const samples = clip([{ seconds: 0.03, amplitude: 0.3 }, { seconds: 0.5, amplitude: 0.0005 }, { seconds: 0.03, amplitude: 0.3 }])
    const result = trimSilence(samples, RATE)
    expect(result.speechMs).toBeLessThan(SPEECH_MIN_MS)
  })

  it('keeps a clip that is already tight', () => {
    const samples = clip([{ seconds: 0.6, amplitude: 0.1 }])
    const result = trimSilence(samples, RATE)
    expect(result.samples.length).toBe(samples.length)
    expect(result.speechMs).toBeGreaterThanOrEqual(560)
  })
})
