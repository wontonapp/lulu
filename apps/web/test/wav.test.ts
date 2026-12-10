import { describe, expect, it } from 'vitest'

import { encodeWav, resampleTo16k, VOICE_RATE } from '../src/lib/wav'

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length))
}

describe('voice WAV encoding', () => {
  it('writes a mono 16-bit 16 kHz RIFF header', () => {
    const bytes = encodeWav(new Float32Array([0, 0.5, -0.5]))
    const view = new DataView(bytes.buffer)
    expect(ascii(bytes, 0, 4)).toBe('RIFF')
    expect(ascii(bytes, 8, 4)).toBe('WAVE')
    expect(ascii(bytes, 12, 4)).toBe('fmt ')
    expect(view.getUint16(20, true)).toBe(1)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(VOICE_RATE)
    expect(view.getUint32(28, true)).toBe(VOICE_RATE * 2)
    expect(view.getUint16(34, true)).toBe(16)
    expect(ascii(bytes, 36, 4)).toBe('data')
    expect(view.getUint32(40, true)).toBe(6)
    expect(view.getUint32(4, true)).toBe(42)
    expect(view.getInt16(44, true)).toBe(0)
    expect(view.getInt16(46, true)).toBe(16_384)
    expect(view.getInt16(48, true)).toBe(-16_383)
  })

  it('clips samples outside the float range', () => {
    const bytes = encodeWav(new Float32Array([2, -2]))
    const view = new DataView(bytes.buffer)
    expect(view.getInt16(44, true)).toBe(0x7fff)
    expect(view.getInt16(46, true)).toBe(-0x7fff)
  })
})

describe('resampling', () => {
  it('keeps 16 kHz input intact and shortens higher rates', () => {
    const input = new Float32Array([0, 1, 0, -1])
    expect(Array.from(resampleTo16k(input, 16_000))).toEqual([0, 1, 0, -1])
    expect(resampleTo16k(input, 48_000)).toHaveLength(1)
    expect(resampleTo16k(new Float32Array(6), 48_000)).toHaveLength(2)
  })

  it('interpolates between source samples', () => {
    expect(Array.from(resampleTo16k(new Float32Array([0, 1]), 32_000))).toEqual([0])
    expect(Array.from(resampleTo16k(new Float32Array([0, 1, 1, 0]), 32_000))).toEqual([0, 1])
  })
})
