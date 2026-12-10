import { createWriteStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { segments } from '@atelier/storage'
import yauzl, { type Entry, type ZipFile } from 'yauzl'

import { ConnectorError } from './types.js'

export interface ZipLimits {
  entries: number
  fileBytes: number
  totalBytes: number
}

export const ZIP_LIMITS: ZipLimits = { entries: 2_000, fileBytes: 20 * 1024 * 1024, totalBytes: 100 * 1024 * 1024 }

export function safePath(name: string): string {
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw new ConnectorError('upstream_error', `压缩包是绝对路径：${name}`)
  if (Buffer.byteLength(name) > 256) throw new ConnectorError('upstream_error', '压缩包路径太长')
  const trimmed = name.replace(/\/+$/, '')
  let parts: string[]
  try {
    parts = segments(trimmed)
  } catch {
    throw new ConnectorError('upstream_error', `压缩包路径不合法：${name}`)
  }
  if (parts.length === 0 || parts.length > 16) throw new ConnectorError('upstream_error', `压缩包目录太深：${name}`)
  return parts.join('/')
}

function ordinaryFile(entry: Entry): boolean {
  const mode = entry.externalFileAttributes >>> 16
  const type = mode & 0o170000
  return type === 0 || type === 0o100000
}

/** Streaming ZIP extraction: ordinary files/directories only, hard limits. */
export async function safeExtractZip(archive: string, dest: string, limits: ZipLimits = ZIP_LIMITS): Promise<void> {
  await rm(dest, { recursive: true, force: true })
  await mkdir(dest, { recursive: true })
  let total = 0
  let count = 0
  try {
    await new Promise<void>((resolve, reject) => {
      yauzl.open(archive, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true }, (error, zip: ZipFile | undefined) => {
        if (error || !zip) return reject(error ?? new Error('zip open failed'))
        const fail = (failure: unknown): void => {
          zip.close()
          reject(failure instanceof ConnectorError ? failure : new ConnectorError('upstream_error', failure instanceof Error ? failure.message : String(failure)))
        }
        zip.on('error', fail)
        zip.on('end', resolve)
        zip.on('entry', (entry: Entry) => {
          void (async () => {
            count += 1
            if (count > limits.entries) throw new ConnectorError('upstream_error', '压缩包条目太多')
            if (entry.generalPurposeBitFlag & 1) throw new ConnectorError('upstream_error', '压缩包里有加密条目')
            const name = safePath(entry.fileName)
            const full = path.join(dest, name)
            if (!full.startsWith(`${dest}${path.sep}`)) throw new ConnectorError('upstream_error', `压缩包越界：${name}`)
            if (entry.fileName.endsWith('/')) {
              await mkdir(full, { recursive: true })
              zip.readEntry()
              return
            }
            const mode = entry.externalFileAttributes >>> 16
            const type = mode & 0o170000
            if (!ordinaryFile(entry)) throw new ConnectorError('upstream_error', `压缩包条目不是普通文件：${name} (${type.toString(8)})`)
            if (entry.uncompressedSize > limits.fileBytes) throw new ConnectorError('upstream_error', `压缩包单文件太大：${name}`)
            await mkdir(path.dirname(full), { recursive: true })
            const stream = await new Promise<Readable>((done, no) =>
              zip.openReadStream(entry, (streamError, inner) => (streamError || !inner ? no(streamError) : done(inner))))
            let bytes = 0
            stream.on('data', (chunk: Buffer) => {
              bytes += chunk.byteLength
              total += chunk.byteLength
              if (bytes > limits.fileBytes || total > limits.totalBytes) {
                stream.destroy(new ConnectorError('upstream_error', '压缩包解压后太大'))
              }
            })
            await pipeline(stream, createWriteStream(full, { flags: 'wx', mode: 0o644 }))
            zip.readEntry()
          })().catch(fail)
        })
        zip.readEntry()
      })
    })
  } catch (error) {
    await rm(dest, { recursive: true, force: true })
    throw error
  }
}
