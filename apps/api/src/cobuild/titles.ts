import { randomUUID } from 'node:crypto'

import type { CobuildTitle } from '@cellar/shared'

import type { Db } from '../db.js'

/** Titles are issued by the platform only; the unique key keeps them once. */
export function award(db: Db, buildId: string, userId: string, kind: CobuildTitle, submissionId: string): void {
  db.raw
    .prepare('INSERT OR IGNORE INTO cobuild_titles (id, build_id, user_id, kind, submission_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(randomUUID(), buildId, userId, kind, submissionId, Date.now())
}
