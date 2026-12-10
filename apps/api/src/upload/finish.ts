import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, copyFile, constants, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

import { relativeInside, safeFilename } from '@atelier/storage'

import { heicToJpeg, sniffImage } from '../media.js'

export const TRANSFORMS = ['none', 'webp-v1', 'jpeg-v1', 'heic-webp-v1'] as const
export type Transform = (typeof TRANSFORMS)[number]

export class UploadError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** Streams the file once; the client hash is only a claim until this passes. */
export async function digest(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function freeName(dir: string, name: string): Promise<string> {
  let target = path.join(dir, name)
  for (let n = 2; await stat(target).then(() => true, () => false); n += 1) {
    target = path.join(dir, name.replace(/(\.[^.]+)?$/, ` (${n})$1`))
  }
  return target
}

function withExtension(name: string, ext: string): string {
  return `${name.replace(/\.[^.]*$/, '')}${ext}`
}

/** 512px WebP for chat bubbles; a failure only means the original is used. */
async function thumbnail(file: string, sha256: string, cacheDir: string): Promise<void> {
  try {
    const target = path.join(cacheDir, `${sha256}.webp`)
    await mkdir(cacheDir, { recursive: true })
    await sharp(file).rotate().resize({ width: 512, height: 512, fit: 'inside' }).webp({ quality: 78 }).toFile(target)
  } catch {
    // Not every "image" is decodable by sharp; the route falls back to the file.
  }
}

export interface FinishDeps {
  root: string
  thumbsDir: string
  reserve: (userId: string, bytes: number) => Promise<void>
  settle: (userId: string, bytes: number) => void
  record: (row: {
    callerId: string
    sha256: string
    transform: Transform
    sourceSize: number
    storedSize: number
    taskId: string
    rel: string
    mtimeMs: number
  }) => void
}

export interface FinishInput {
  callerId: string
  taskId?: string
  /** Final directory; required with taskId, and for staging it is the token dir. */
  targetDir: string
  /** Temporary file that the store handed over; it is consumed. */
  temp: string
  name: string
  transform: Transform
  sha256: string
  sourceSize: number
  /** Owner charged by the quota; a shared task's caller may differ. */
  quotaUserId?: string
}

/**
 * The one tail shared by tus and the mint staging route. The temp file is
 * verified, converted, quota-charged, moved under its final name, indexed and
 * thumbnailed; `rel` is the task-relative path handed back to the client.
 */
export async function finishUpload(deps: FinishDeps, input: FinishInput): Promise<{ rel: string; size: number; sha256: string }> {
  const actual = await digest(input.temp)
  if (actual !== input.sha256) {
    await rm(input.temp, { force: true })
    throw new UploadError(422, 'checksum_mismatch', '上传内容和声明的哈希对不上')
  }
  const info = await stat(input.temp)
  if (info.size !== input.sourceSize) {
    await rm(input.temp, { force: true })
    throw new UploadError(422, 'checksum_mismatch', '上传字节数和声明不符')
  }

  let file = input.temp
  let name = safeFilename(input.name)
  let size = info.size
  let mime = ''
  const sniffed = await sniffImage(file).catch(() => undefined)
  if (input.transform === 'heic-webp-v1') {
    if (sniffed !== 'image/heic') {
      await rm(file, { force: true })
      throw new UploadError(422, 'unsupported', '这不是 HEIC 照片')
    }
    try {
      const jpeg = await heicToJpeg(file, Number.POSITIVE_INFINITY)
      if (!jpeg) throw new Error('decode failed')
      const webp = await sharp(jpeg).rotate().resize({ width: 1600, height: 1600, fit: 'inside' }).webp({ quality: 80 }).toBuffer()
      await rm(file, { force: true })
      file = `${input.temp}.webp`
      await writeFile(file, webp)
      name = withExtension(name, '.webp')
      size = webp.byteLength
      mime = 'image/webp'
    } catch (error) {
      await rm(file, { force: true })
      if (error instanceof UploadError) throw error
      throw new UploadError(422, 'heic_convert_failed', '这张 HEIC 转不出来')
    }
  }

  if (input.transform === 'webp-v1') name = withExtension(name, '.webp')
  else if (input.transform === 'jpeg-v1') name = withExtension(name, '.jpg')
  const dir = input.targetDir
  await mkdir(dir, { recursive: true, mode: 0o777 })
  const target = path.resolve(await freeName(dir, name))
  if (relativeInside(path.resolve(dir), target) === null) throw new UploadError(400, 'invalid_input', '文件名逃出了上传目录')
  const charged = input.taskId === undefined ? 0 : size
  const quotaUser = input.quotaUserId ?? input.callerId
  if (input.taskId !== undefined) {
    try {
      await deps.reserve(quotaUser, charged)
    } catch (error) {
      await rm(file, { force: true })
      throw error
    }
  }
  try {
    try {
      await rename(file, target)
    } catch {
      // tus temp and storage may sit on different filesystems.
      await copyFile(file, target, constants.COPYFILE_FICLONE)
      await rm(file, { force: true })
    }
    await chmod(target, 0o666)
    // tus asks the store for offset/expiry right after the hook; a zero-byte
    // placeholder is enough and keeps no shared inode with the user's file.
    if (input.taskId !== undefined) await writeFile(input.temp, '').catch(() => undefined)
  } catch (error) {
    await rm(target, { force: true })
    throw error
  } finally {
    if (input.taskId !== undefined) deps.settle(quotaUser, charged)
  }

  const finalInfo = await stat(target)
  const rel = input.taskId === undefined ? path.relative(deps.root, target).split(path.sep).join('/') : path.join('uploads', path.basename(target)).split(path.sep).join('/')
  if (input.taskId !== undefined) {
    deps.record({
      callerId: input.callerId,
      sha256: actual,
      transform: input.transform,
      sourceSize: input.sourceSize,
      storedSize: size,
      taskId: input.taskId,
      rel,
      mtimeMs: finalInfo.mtimeMs,
    })
  }
  const kind = mime === '' ? await sniffImage(target).catch(() => undefined) : mime
  if (kind?.startsWith('image/')) await thumbnail(target, actual, deps.thumbsDir)
  return { rel, size, sha256: actual }
}
