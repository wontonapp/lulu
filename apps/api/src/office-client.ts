import { spawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import { StorageError } from '@atelier/storage'
import { createLimit, LimitBusy } from '@cellar/shared'

/** Two conversions at a time; 8 may wait 15 s, the rest get 503. */
export const officeLimit = createLimit(2, 8, 15_000)

export const OFFICE_MAX_BYTES = 64 * 1024 * 1024
/** Longer than Gotenberg's own 120 s request timeout so its answer wins. */
const TIMEOUT_MS = 130_000

export async function withOffice<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await officeLimit(work)
  } catch (error) {
    if (error instanceof LimitBusy) throw new StorageError('quota_exceeded', '预览繁忙，稍后再试', 503)
    throw error
  }
}

function mapFailure(status: number, message: string): StorageError {
  if (status === 413) return new StorageError('invalid_input', '文件超过 64 MB，不支持在线预览，请下载后查看。', 413)
  if (status === 400) return new StorageError('invalid_input', message.slice(0, 300) || '转换服务不收这个文件', 422)
  if (status === 429 || status === 503) return new StorageError('quota_exceeded', '预览繁忙，稍后再试', 503)
  if (status === 504) return new StorageError('internal', '转换太久没完成，再试一次', 504)
  // LibreOffice's own failures arrive as 500 with the reason in the body; they
  // are not proof that the document itself is broken.
  return new StorageError('internal', `转换服务出错（${status}）：${message.slice(0, 300) || '没有说明'}`, 502)
}

/** Plain text of a PDF through poppler; the API already ships it for scans. */
function pdfText(pdf: Buffer): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  const child = spawn('pdftotext', ['-layout', '-', '-'], { signal: AbortSignal.timeout(TIMEOUT_MS) })
  const out: Buffer[] = []
  const err: Buffer[] = []
  child.stdout.on('data', (chunk: Buffer) => out.push(chunk))
  child.stderr.on('data', (chunk: Buffer) => err.push(chunk))
  child.on('error', (error) => {
    if (error.name === 'AbortError') return reject(new StorageError('internal', '转换太久没完成，再试一次', 504))
    reject(new StorageError('internal', `pdftotext: ${error.message}`, 502))
  })
  child.on('close', (code) => {
    if (code === 0) return resolve(Buffer.concat(out).toString('utf8'))
    const reason = Buffer.concat(err).toString('utf8')
    if (/password/i.test(reason)) return reject(new StorageError('invalid_input', '这个文件打不开，可能是坏了或者加了密码', 422))
    reject(new StorageError('internal', reason.trim() || `pdftotext exit ${code}`, 502))
  })
  child.stdin.on('error', () => undefined)
  child.stdin.end(pdf)
  return promise
}

/**
 * One file to Gotenberg's LibreOffice route. Gotenberg runs as its own
 * loopback container, so the API never needs LibreOffice or a Docker socket.
 */
async function convertPdf(url: string, data: Buffer, name: string, timeoutMs: number, sheets: boolean): Promise<Buffer> {
  const form = new FormData()
  form.append('files', new Blob([new Uint8Array(data)]), path.basename(name))
  // Wide sheets otherwise split columns across PDF pages before pdftotext.
  if (sheets) form.append('singlePageSheets', 'true')
  let response: Response
  try {
    response = await fetch(`${url}/forms/libreoffice/convert`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    const failure = error as Error
    if (failure.name === 'TimeoutError' || failure.name === 'AbortError') {
      throw new StorageError('internal', '转换太久没完成，再试一次', 504)
    }
    throw new StorageError('internal', `转换服务连不上：${failure.message}`, 503)
  }
  if (!response.ok) {
    const raw = await response.text().catch(() => '')
    let message = raw
    try {
      const parsed = JSON.parse(raw) as { message?: unknown }
      if (typeof parsed.message === 'string') message = parsed.message
    } catch {
      // Gotenberg's default error body is plain text.
    }
    throw mapFailure(response.status, message)
  }
  const pdf = Buffer.from(await response.arrayBuffer())
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new StorageError('internal', '转换服务没有返回 PDF', 502)
  }
  if (pdf.byteLength > OFFICE_MAX_BYTES) {
    throw new StorageError('invalid_input', '转换出来的文件太大，请下载原件后查看。', 413)
  }
  return pdf
}

/**
 * PDF for preview, or plain text for file_read. PDFs go straight to
 * pdftotext in text mode; everything else goes through Gotenberg first.
 */
export async function convertOfficeFile(
  url: string,
  file: string,
  mode: 'pdf' | 'txt',
  maxBytes = OFFICE_MAX_BYTES,
  timeoutMs = TIMEOUT_MS,
): Promise<Buffer> {
  const info = await stat(file)
  if (info.size > maxBytes) {
    throw new StorageError('invalid_input', '文件超过 64 MB，不支持在线预览，请下载后查看。', 413)
  }
  const data = await readFile(file)
  const sheets = mode === 'txt' && /\.(xlsx?|ods)$/i.test(file)
  if (mode === 'txt') {
    if (/\.pdf$/i.test(file)) return Buffer.from(await pdfText(data))
    return Buffer.from(await pdfText(await convertPdf(url, data, file, timeoutMs, sheets)))
  }
  return convertPdf(url, data, file, timeoutMs, false)
}

/** Plain text for file_read / prompt context; same converter. */
export async function convertOfficeText(url: string, file: string): Promise<string> {
  return (await convertOfficeFile(url, file, 'txt')).toString('utf8')
}

