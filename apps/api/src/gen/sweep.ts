import { readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

export const ORPHAN_DAYS = 7
export const STAGING_HOURS = 24

const DAY = 86_400_000
const FILE_COLUMNS = ['file_id', 'preview_file_id', 'cover_file_id', 'detail_file_id', 'small_file_id', 'preview_small_file_id', 'frame_thumb_file_id']
const JOB_REFS = FILE_COLUMNS.map((column) => `j.${column} = gen_files.id`).join(' OR ')

/**
 * Failed generations and abandoned uploads otherwise stay on disk forever.
 * A file still referenced by a job, a draft or a sold item stays; so does a
 * staging directory whose upload may yet be consumed.
 */
export async function sweepGenLeftovers(db: DatabaseSync, storageRoot: string, now = Date.now()): Promise<number> {
  const cutoff = now - ORPHAN_DAYS * DAY
  const rows = db
    .prepare(
      `SELECT id, path FROM gen_files
       WHERE created_at < ? AND item_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM gen_jobs j WHERE ${JOB_REFS})
         AND NOT EXISTS (SELECT 1 FROM mint_drafts d WHERE instr(d.files, gen_files.id) > 0)`,
    )
    .all(cutoff) as unknown as { id: string; path: string}[]
  for (const row of rows) {
    await rm(row.path, { force: true })
    db.prepare('DELETE FROM gen_files WHERE id = ?').run(row.id)
  }

  const staging = path.join(storageRoot, 'staging')
  const cutoffMs = now - STAGING_HOURS * 3_600_000
  const users = await readdir(staging, { withFileTypes: true }).catch(() => [])
  for (const user of users) {
    if (!user.isDirectory()) continue
    const uploads = await readdir(path.join(staging, user.name), { withFileTypes: true }).catch(() => [])
    for (const upload of uploads) {
      const target = path.join(staging, user.name, upload.name)
      const info = await stat(target).catch(() => null)
      if (info && info.mtimeMs < cutoffMs) await rm(target, { recursive: true, force: true })
    }
  }
  return rows.length
}
