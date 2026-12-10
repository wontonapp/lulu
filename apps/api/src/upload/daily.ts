import type { Db } from '../db.js'
import { UploadError } from './finish.js'

export const utcDay = (now = Date.now()): string => new Date(now).toISOString().slice(0, 10)

/**
 * Bytes accepted per caller per UTC day. The check happens when an upload is
 * created and the bytes are added when it finishes; concurrent opens may cross
 * the line slightly, which is cheaper than holding reservations for uploads
 * that never arrive.
 */
export function assertDailyUpload(db: Db, userId: string, add: number, limit: number): void {
  if (add <= 0) return
  const used = db.dailyUploadBytes(userId, utcDay())
  if (used + add > limit) {
    throw new UploadError(429, 'daily_upload_limit', `今天的上传到上限了（${Math.floor(limit / 1024 / 1024)} MB）`)
  }
}

export function addDailyUpload(db: Db, userId: string, bytes: number): void {
  if (bytes > 0) db.addDailyUploadBytes(userId, utcDay(), bytes)
}
