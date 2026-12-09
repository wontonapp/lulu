import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { convertOfficeFile, withOffice } from './office-client.js'
import { StorageError } from '@atelier/storage'
import { createLimit, LimitBusy } from '@cellar/shared'

const run = promisify(execFile)
const converting = new Map<string, Promise<{ file: string; pages: number }>>()
const rendering = new Map<string, Promise<void>>()
const pdfLimit = createLimit(3, 20, 60_000)

async function exists(file: string): Promise<boolean> {
  return stat(file).then(() => true, () => false)
}

async function atomic(target: string, write: (temp: string) => Promise<string>): Promise<void> {
  const temp = `${target}.${randomUUID()}.tmp`
  try {
    const done = await write(temp)
    await rename(done, target)
  } finally {
    await rm(temp, { force: true })
    await rm(`${temp}.png`, { force: true })
  }
}

function renderFailure(error: unknown): StorageError {
  if (error instanceof StorageError) return error
  if (error instanceof LimitBusy) return new StorageError('quota_exceeded', '预览繁忙，稍后再试', 503)
  const failure = error as { stderr?: string; killed?: boolean; code?: string | number }
  if (/password|encrypted/i.test(failure.stderr ?? '')) {
    return new StorageError('invalid_input', '这个文件加了密码，打不开。', 422)
  }
  if (failure.killed || failure.code === 'ETIMEDOUT') return new StorageError('internal', '预览转得有点久，稍后重试。', 504)
  return new StorageError('internal', '预览服务没转出来，稍后重试。', 502)
}

function pagesOf(stdout: string): number {
  return Number(/^Pages:\s+(\d+)$/m.exec(stdout)?.[1] ?? 0)
}

async function ensurePdf(source: string, pdf: string, officeUrl: string): Promise<{ file: string; pages: number }> {
  if (await exists(pdf)) {
    const { stdout } = await run('pdfinfo', [pdf], { timeout: 30_000 }).catch((error: unknown) => {
      throw renderFailure(error)
    })
    const pages = pagesOf(stdout)
    if (!pages) throw new StorageError('invalid_input', '这份文件翻不出页，换一份试试。', 422)
    return { file: pdf, pages }
  }
  const live = converting.get(pdf)
  if (live) return live
  const job = withOffice(async () => {
    const bytes = await convertOfficeFile(officeUrl, source, 'pdf')
    let pages = 0
    await atomic(pdf, async (temp) => {
      await writeFile(temp, bytes)
      const { stdout } = await run('pdfinfo', [temp], { timeout: 30_000 }).catch((error: unknown) => {
        throw renderFailure(error)
      })
      pages = pagesOf(stdout)
      if (!pages) throw new StorageError('invalid_input', '这份文件翻不出页，换一份试试。', 422)
      return temp
    })
    return { file: pdf, pages }
  }).finally(() => converting.delete(pdf))
  converting.set(pdf, job)
  return job
}

/**
 * One page of an Office file or PDF as PNG. Both the converted PDF and the
 * page image are written through rename, and concurrent calls share one
 * conversion/render; a failed cache file is therefore never left in place.
 */
export async function renderDocumentPage(
  source: string,
  cacheDir: string,
  kind: 'office' | 'pdf',
  officeUrl: string,
  page: number,
): Promise<{ file: string; page: number; pages: number }> {
  const info = await stat(source)
  const key = createHash('sha1').update(`${source}:${info.size}:${Math.round(info.mtimeMs)}`).digest('base64url').slice(0, 16)
  const base = path.join(cacheDir, `page-${key}`)
  await mkdir(cacheDir, { recursive: true })
  let pdf = source
  let pages = 0
  if (kind === 'office') {
    const checked = await ensurePdf(source, `${base}.pdf`, officeUrl).catch((error: unknown) => {
      throw renderFailure(error)
    })
    pdf = checked.file
    pages = checked.pages
  } else {
    const { stdout } = await run('pdfinfo', [pdf], { timeout: 30_000 }).catch((error: unknown) => {
      throw renderFailure(error)
    })
    pages = pagesOf(stdout)
    if (!pages) throw new StorageError('invalid_input', '这份文件翻不出页，换一份试试。', 422)
  }
  const n = Math.min(Math.max(1, Math.trunc(page) || 1), pages)
  const stem = `${base}-${n}`
  const png = `${stem}.png`
  if (!(await exists(png))) {
    const live = rendering.get(png)
    if (live) await live
    else {
      const job = pdfLimit(async () => {
        await atomic(png, async (temp) => {
          await run('pdftoppm', ['-f', String(n), '-l', String(n), '-r', '110', '-png', '-singlefile', pdf, temp], { timeout: 60_000 }).catch((error: unknown) => {
            throw renderFailure(error)
          })
          return `${temp}.png`
        })
      }).catch((error: unknown) => {
        throw renderFailure(error)
      }).finally(() => rendering.delete(png))
      rendering.set(png, job)
      await job
    }
  }
  return { file: png, page: n, pages }
}
