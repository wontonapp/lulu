import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterEach, describe, expect, it } from 'vitest'

import { H3Backend } from '../src/gen/h3.js'

const run = promisify(execFile)
const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const task of cleanup.splice(0)) await task()
})

/** Width/height of the first PNG in a multipart body. */
function pngSize(body: Buffer): { width: number; height: number } {
  const start = body.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  expect(start).toBeGreaterThanOrEqual(0)
  return { width: body.readUInt32BE(start + 16), height: body.readUInt32BE(start + 20) }
}

/** One text field of a multipart body. */
function field(body: Buffer, name: string): string | undefined {
  return body.toString('latin1').match(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)\\r\\n`))?.[1]
}

describe('H3 input', () => {
  it('scales the portrait to 768 and sends frames from the duration', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'h3-test-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const portrait = path.join(dir, 'portrait.png')
    await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=1024x1024', '-frames:v', '1', portrait])
    let uploaded = Buffer.alloc(0)
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        uploaded = Buffer.concat(chunks)
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ id: 'j1' }))
      })
    })
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no port')
    const backend = new H3Backend({ id: 'h', label: 'h', url: `http://127.0.0.1:${address.port}`, maxConcurrent: 1, device: 'd', edge: 768 })
    await backend.submit({ prompt: 'x', durationSec: 8, seed: '1', portrait })
    expect(pngSize(uploaded)).toEqual({ width: 768, height: 768 })
    expect(field(uploaded, 'duration')).toBe('8')
    expect(field(uploaded, 'num_frames')).toBe('192')
    await backend.submit({ prompt: 'x', durationSec: 3, seed: '1', portrait })
    expect(field(uploaded, 'duration')).toBe('3')
    expect(field(uploaded, 'num_frames')).toBe('72')
  })
})
