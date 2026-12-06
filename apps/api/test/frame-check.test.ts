import { readdirSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { checkFrames } from '../src/gen/frame-check.js'

const ROOT = path.join(import.meta.dirname, 'fixtures', 'frames')

function cases(kind: 'good' | 'bad'): { name: string; video: string; portrait: string }[] {
  const dir = path.join(ROOT, kind)
  const files = readdirSync(dir).filter((file) => file.endsWith('.mp4')).sort()
  return files.map((file) => ({ name: file, video: path.join(dir, file), portrait: path.join(dir, `${file.slice(0, -4)}-portrait.png`) }))
}

describe('frame gate on real cuts', () => {
  it.each(cases('good'))('passes $name', async ({ video, portrait }) => {
    const verdict = await checkFrames(video, portrait)
    expect(verdict.ok, JSON.stringify(verdict.worst)).toBe(true)
  })

  it.each(cases('bad'))('stops $name', async ({ video, portrait }) => {
    const verdict = await checkFrames(video, portrait)
    expect(verdict.ok, JSON.stringify(verdict.worst)).toBe(false)
  })
})
