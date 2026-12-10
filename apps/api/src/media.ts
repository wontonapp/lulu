import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, open, readFile, readdir, rm, stat, writeFile, type FileHandle } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import convert from 'heic-convert'

const run = promisify(execFile)
const MAX_VISION_BYTES = 8 * 1024 * 1024
const MAX_HEIC_BYTES = 24 * 1024 * 1024
const MAX_SCAN_PAGES = 5
const MAX_SCAN_PAGE_BYTES = 1_500_000

const MAGIC: readonly [Buffer, string][] = [
  [Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png'],
  [Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg'],
  [Buffer.from('GIF87a'), 'image/gif'],
  [Buffer.from('GIF89a'), 'image/gif'],
  [Buffer.from('RIFF'), 'image/webp'],
  [Buffer.from('BM'), 'image/bmp'],
]

/** Real media type from the first bytes; the extension alone is not trusted. */
export async function sniffImage(file: string | FileHandle): Promise<string | undefined> {
  const handle = typeof file === 'string' ? await open(file, 'r') : file
  try {
    const bytes = Buffer.alloc(16)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    const head = bytes.subarray(0, bytesRead)
    for (const [signature, mime] of MAGIC) {
      if (head.subarray(0, signature.length).equals(signature)) {
        return mime === 'image/webp' && head.subarray(8, 12).toString('latin1') !== 'WEBP' ? undefined : mime
      }
    }
    if (head.subarray(4, 8).toString('latin1') === 'ftyp') {
      const brand = head.subarray(8, 12).toString('latin1')
      if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return 'image/heic'
    }
    return undefined
  } finally {
    if (typeof file === 'string') await handle.close()
  }
}

export function isHeic(ext: string): boolean {
  return ext === 'heic' || ext === 'heif'
}

/** iPhone photos cannot be shown in Chrome and are not model-readable; decode to JPEG. */
export async function heicToJpeg(file: string, maxBytes = MAX_VISION_BYTES): Promise<Buffer | undefined> {
  const info = await stat(file)
  if (!info.isFile() || info.size > MAX_HEIC_BYTES) return undefined
  return heicJpeg(await readFile(file), maxBytes)
}

/** Convert HEIC bytes already read through an open handle. */
export async function heicJpeg(input: Buffer, maxBytes = MAX_VISION_BYTES): Promise<Buffer | undefined> {
  const buffer = await convert({ buffer: input, format: 'JPEG', quality: 0.82 })
  return buffer.byteLength > maxBytes ? undefined : Buffer.from(buffer)
}

/** Cached HEIC preview: repeated opens reuse the JPEG until the file changes. */
export async function heicPreview(file: string, cacheDir: string): Promise<Buffer | undefined> {
  const info = await stat(file)
  if (!info.isFile() || info.size > MAX_HEIC_BYTES) return undefined
  const key = createHash('sha1').update(file).digest('base64url').slice(0, 16)
  const target = path.join(cacheDir, `heic-${key}-${info.size}-${Math.round(info.mtimeMs)}.jpg`)
  const cached = await readFile(target).catch(() => undefined)
  if (cached) return cached
  const jpeg = await heicToJpeg(file)
  if (!jpeg) return undefined
  await mkdir(cacheDir, { recursive: true })
  await writeFile(target, jpeg)
  return jpeg
}

export type PdfState = 'text' | 'scan' | 'encrypted' | 'unknown'

/**
 * Distinguishes a normal PDF from a scan and a password-protected one.
 * `pdftotext` is fast and already a preview dependency.
 */
export async function pdfState(file: string): Promise<PdfState> {
  try {
    const { stdout } = await run('pdftotext', ['-l', '3', file, '-'], { timeout: 20_000, maxBuffer: 2 * 1024 * 1024 })
    return stdout.replace(/\s+/g, '').length >= 20 ? 'text' : 'scan'
  } catch (error) {
    const failure = error as { stderr?: string; message?: string }
    return /password|encrypted/i.test(`${failure.stderr ?? ''} ${failure.message ?? ''}`) ? 'encrypted' : 'unknown'
  }
}

/** First pages of a scan as JPEGs, cached by file identity; the model can read them. */
export async function scanPdfPages(file: string, cacheDir: string): Promise<Buffer[]> {
  const info = await stat(file)
  const key = createHash('sha1').update(file).digest('base64url').slice(0, 16)
  const base = path.join(cacheDir, `scan-${key}-${info.size}-${Math.round(info.mtimeMs)}`)
  const marker = `${base}.done`
  let names = await readdir(cacheDir).catch(() => [] as string[])
  if (!names.includes(path.basename(marker))) {
    await mkdir(cacheDir, { recursive: true })
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-scan-'))
    try {
      await run('pdftoppm', ['-jpeg', '-r', '100', '-f', '1', '-l', String(MAX_SCAN_PAGES), file, path.join(dir, 'p')], {
        timeout: 60_000,
        maxBuffer: 4 * 1024 * 1024,
      })
      const produced = (await readdir(dir)).filter((name) => name.endsWith('.jpg')).sort()
      for (const [index, name] of produced.slice(0, MAX_SCAN_PAGES).entries()) {
        const bytes = await readFile(path.join(dir, name))
        if (bytes.byteLength > MAX_SCAN_PAGE_BYTES) continue
        await writeFile(`${base}-${index + 1}.jpg`, bytes)
      }
      await writeFile(marker, String(produced.length))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
    names = await readdir(cacheDir).catch(() => [] as string[])
  }
  const pages: Buffer[] = []
  for (let index = 1; index <= MAX_SCAN_PAGES; index += 1) {
    const page = await readFile(`${base}-${index}.jpg`).catch(() => undefined)
    if (page) pages.push(page)
  }
  return pages
}
