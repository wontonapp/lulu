// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { playNotify } from '../src/features/notifications/sound'

afterEach(() => vi.unstubAllGlobals())

describe('the completion sound', () => {
  it('loads an audio file that exists in public', () => {
    const made: string[] = []
    vi.stubGlobal('Audio', class {
      currentTime = 0
      constructor(src?: string) { if (src) made.push(src) }
      play = () => Promise.resolve()
    })
    localStorage.setItem('atelier.sound', 'on')
    playNotify()
    expect(made).toHaveLength(1)
    const file = path.join(import.meta.dirname, '../public', made[0]!)
    expect(existsSync(file)).toBe(true)
    const bytes = readFileSync(file)
    expect(bytes.length).toBeGreaterThan(1_000)
    expect(bytes.subarray(0, 3).toString('latin1') === 'ID3' || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)).toBe(true)
  })
})
