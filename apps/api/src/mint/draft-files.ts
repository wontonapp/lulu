import { rm } from 'node:fs/promises'

import type { Db } from '../db.js'
import type { DraftRow, MintFile } from './types.js'

/** Every stored file a draft points at, deduplicated. */
export function draftFileIds(files: MintFile[]): string[] {
  const ids = new Set<string>()
  for (const file of files) {
    for (const id of [file.fileId, file.previewFileId, file.coverFileId, file.detailFileId, file.smallFileId, file.previewSmallFileId]) {
      if (typeof id === 'string') ids.add(id)
    }
  }
  return [...ids]
}

export function filesOfDraft(row: DraftRow): MintFile[] {
  const parsed = JSON.parse(row.files) as unknown
  return Array.isArray(parsed) ? (parsed as MintFile[]) : []
}

/** Losing or abandoned drafts take their clean, preview and cover with them. */
export function forgetDrafts(db: Db, drafts: DraftRow[], keep?: Set<string>): void {
  for (const draft of drafts) {
    for (const id of draftFileIds(filesOfDraft(draft))) {
      if (keep?.has(id) === true) continue
      const row = db.raw.prepare('SELECT path, item_id FROM gen_files WHERE id = ?').get(id) as { path: string; item_id: string | null } | undefined
      if (!row || row.item_id !== null) continue
      // Job rows keep the audit trail; their file references go with the file.
      for (const column of ['file_id', 'preview_file_id', 'cover_file_id', 'detail_file_id', 'small_file_id', 'preview_small_file_id']) {
        db.raw.prepare(`UPDATE gen_jobs SET ${column} = NULL WHERE ${column} = ?`).run(id)
      }
      db.raw.prepare('DELETE FROM gen_files WHERE id = ?').run(id)
      void rm(row.path, { force: true })
    }
  }
}
