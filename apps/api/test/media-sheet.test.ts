import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterEach, describe, expect, it } from 'vitest'

import { cleanup, harness } from './mint-helpers.js'

const run = promisify(execFile)
afterEach(cleanup)

const COLORS = [
  ['red', [255, 0, 0]],
  ['green', [0, 128, 0]],
  ['blue', [0, 0, 255]],
  ['yellow', [255, 255, 0]],
  ['magenta', [255, 0, 255]],
  ['cyan', [0, 255, 255]],
] as const

describe('contact sheet layout', () => {
  it('keeps every row whole and in frame order', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sheet-test-'))
    try {
      const frames: Buffer[] = []
      for (const [name] of COLORS) {
        const file = path.join(dir, `${name}.png`)
        await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${name}:s=240x240`, '-frames:v', '1', file])
        frames.push(await readFile(file))
      }
      const built = await harness()
      const sheet = await built.media.contactSheet(frames)
      const raw = path.join(dir, 'sheet.rgb')
      const sheetFile = path.join(dir, 'sheet.jpg')
      await writeFile(sheetFile, sheet)
      await run('ffmpeg', ['-v', 'error', '-y', '-i', sheetFile, '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw])
      const bytes = await readFile(raw)
      const width = 960
      for (const [index, [, color]] of COLORS.entries()) {
        const x = (index % 3) * 320 + 160
        const y = Math.floor(index / 3) * 320 + 160
        const at = (y * width + x) * 3
        const got = [bytes[at]!, bytes[at + 1]!, bytes[at + 2]!]
        for (let channel = 0; channel < 3; channel += 1) {
          expect(Math.abs(got[channel]! - color[channel]!), `frame ${index + 1} channel ${channel} (${got})`).toBeLessThan(50)
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
