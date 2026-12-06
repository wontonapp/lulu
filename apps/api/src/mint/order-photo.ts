import { stat } from 'node:fs/promises'
import path from 'node:path'

import type { GenFile } from '../gen/media.js'
import { heicToJpeg, sniffImage } from '../media.js'
import { HttpError } from '../tasks.js'
import type { MintContext } from './context.js'

const STAGED = /^staging\/[^/]+\/[^/]+\/[^/]+$/
/** The chat upload cap; the vision call and the renderer never see more. */
const MAX_SOURCE = 512 * 1024 * 1024

/**
 * Copies the owner's staged upload into mint media, shrunk to a JPEG and owned
 * by the order. Also accepts an already stored mint file id.
 */
export async function ingestOrderPhoto(ctx: MintContext, userId: string, raw: unknown, orderId: string): Promise<GenFile | undefined> {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw !== 'string') throw new HttpError(400, 'invalid_input', '照片没传上来，换一张')
  let source: string
  if (STAGED.test(raw)) {
    if (!raw.startsWith(`staging/${userId}/`)) throw new HttpError(403, 'forbidden', '这张照片不是你的')
    source = path.join(ctx.storageRoot, raw)
  } else {
    // A stored file id handed back by an earlier call; the order gets its own copy.
    const file = ctx.media.file(raw)
    if (!file) throw new HttpError(409, 'conflict', '照片不在了，换一张')
    source = file.path
  }
  const info = await stat(source).catch(() => undefined)
  if (!info?.isFile()) throw new HttpError(400, 'invalid_input', '照片没传上来，换一张')
  if (info.size > MAX_SOURCE) throw new HttpError(413, 'invalid_input', '照片太大，压小一点再传')
  const mime = await sniffImage(source)
  if (mime === undefined) throw new HttpError(400, 'invalid_input', '这不像一张照片，换一张')
  if (mime === 'image/heic') {
    const jpeg = await heicToJpeg(source).catch(() => undefined)
    if (!jpeg) throw new HttpError(400, 'invalid_input', 'iPhone 的这张照片读不了，换一张 JPEG 或截图')
    return ctx.media.storeBytes(jpeg, { name: 'photo.jpg', mime: 'image/jpeg', orderId })
  }
  return ctx.media.storePhoto(source, orderId).catch(() => {
    throw new HttpError(400, 'invalid_input', '这张照片解不开，换一张')
  })
}

/** Losing versions and the order's own photo go together. */
export function forgetOrderPhoto(ctx: MintContext, orderId: string): void {
  const rows = ctx.db.raw
    .prepare("SELECT * FROM gen_files WHERE order_id = ? AND name LIKE 'photo.%' AND draft_id IS NULL AND item_id IS NULL")
    .all(orderId) as unknown as GenFile[]
  for (const row of rows) ctx.media.forgetNow(row)
}
