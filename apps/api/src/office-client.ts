import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import { createLimit, LimitBusy } from '@cellar/shared'
import { StorageError } from '@atelier/storage'

/** Two conversions at a time; 8 may wait 15 s, the rest get 503. */
export const officeLimit = createLimit(2, 8, 15_000)

export const OFFICE_MAX_BYTES = 64 * 1024 * 1024

export async function withOffice<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await officeLimit(work)
  } catch (error) {
    if (error instanceof LimitBusy) throw new StorageError('quota_exceeded', '预览繁忙，稍后再试', 503)
    throw error
  }
}

function mapFailure(status: number, code: string, message: string): StorageError {
  if (code === 'busy' || status === 503) return new StorageError('quota_exceeded', '预览繁忙，稍后再试', 503)
  if (code === 'unopenable' || status === 422) {
    return new StorageError('invalid_input', message || '这个文件打不开，可能是坏了或者加了密码', 422)
  }
  if (code === 'timeout' || status === 504) return new StorageError('internal', '转换太久没完成，再试一次', 504)
  return new StorageError('internal', message || `office converter ${status}`, 502)
}

/**
 * Sends one file to sandboxd's isolated converter. The API never runs soffice
 * itself and never sees the converter's temp paths or raw log framing.
 */
export async function convertOfficeFile(
  url: string,
  key: string,
  file: string,
  mode: 'pdf' | 'txt',
  maxBytes = OFFICE_MAX_BYTES,
): Promise<Buffer> {
  const info = await stat(file)
  if (info.size > maxBytes) {
    throw new StorageError('invalid_input', '文件超过 64 MB，不支持在线预览，请下载后查看。', 413)
  }
  const data = await readFile(file)
  let response: Response
  try {
    response = await fetch(`${url}/office/convert?name=${encodeURIComponent(path.basename(file))}${mode === 'txt' ? '&to=txt' : ''}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-sandbox-key': key },
      body: data,
      signal: AbortSignal.timeout(120_000),
    })
  } catch (error) {
    throw new StorageError('internal', `转换服务连不上：${(error as Error).message}`, 503)
  }
  if (!response.ok) {
    const raw = await response.text().catch(() => '')
    let code = ''
    let message = ''
    try {
      const parsed = JSON.parse(raw) as { error?: { code?: string; message?: string } }
      code = parsed.error?.code ?? ''
      message = parsed.error?.message ?? ''
    } catch {
      message = raw.slice(0, 300)
    }
    throw mapFailure(response.status, code, message)
  }
  return Buffer.from(await response.arrayBuffer())
}

/** Plain text for file.read / prompt context; same isolated converter. */
export async function convertOfficeText(url: string, key: string, file: string): Promise<string> {
  return (await convertOfficeFile(url, key, file, 'txt')).toString('utf8')
}
