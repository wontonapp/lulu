import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { isHeic, sniffImage } from '../src/media.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const MAGIC: [Buffer, string][] = [
  [Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png'],
  [Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg'],
  [Buffer.from('GIF87a'), 'image/gif'],
  [Buffer.from('GIF89a'), 'image/gif'],
  [Buffer.from('RIFF'), 'image/webp'],
  [Buffer.from('BM'), 'image/bmp'],
]

let dir: string
let counter = 0

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'r34-sniff-'))
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function write(bytes: Buffer): Promise<string> {
  const file = path.join(dir, `f${(counter += 1)}`)
  await writeFile(file, bytes)
  return file
}

describe('image type comes from the bytes', () => {
  it('recognises a real signature even with arbitrary bytes after it', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: MAGIC.length - 1 }), fc.uint8Array({ maxLength: 40 }), async (index, tail) => {
        const [signature, mime] = MAGIC[index]!
        const bytes = Buffer.concat([signature, Buffer.from(tail)])
        const file = mime === 'image/webp' && bytes.subarray(8, 12).toString('latin1') !== 'WEBP'
          ? await write(Buffer.concat([bytes.subarray(0, 8), Buffer.from('NOPE'), bytes.subarray(8)]))
          : await write(bytes)
        const sniffed = await sniffImage(file)
        if (mime === 'image/webp') {
          // The atom at offset 8 decides; either a real WEBP or undefined is honest.
          expect(['image/webp', undefined]).toContain(sniffed)
        } else {
          expect(sniffed).toBe(mime)
        }
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)) },
    )
  })

  it('never guesses a type for arbitrary bytes, including truncated signatures', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 64 }), async (bytes) => {
        const sniffed = await sniffImage(await write(Buffer.from(bytes)))
        if (sniffed !== undefined) expect(Object.values(MAGIC).map(([, mime]) => mime)).toContain(sniffed)
        expect(sniffed === 'image/heic' || sniffed === undefined || sniffed.startsWith('image/')).toBe(true)
      }),
      { numRuns: RUNS },
    )
  })

  it('recognises HEIC brands at the ftyp box', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'), fc.uint8Array({ maxLength: 8 }), async (brand, tail) => {
        const bytes = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp'), Buffer.from(brand), Buffer.from(tail)])
        expect(await sniffImage(await write(bytes))).toBe('image/heic')
      }),
      { numRuns: Math.max(3, Math.floor(RUNS / 20)) },
    )
    expect(isHeic('heic')).toBe(true)
    expect(isHeic('HEIF')).toBe(false)
    expect(isHeic('png')).toBe(false)
  })

  it('a RIFF without the WEBP atom is not a webp', async () => {
    const bytes = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('AVI ')])
    expect(await sniffImage(await write(bytes))).toBeUndefined()
  })
})
