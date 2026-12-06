import { mkdtemp, mkdir, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ORPHAN_DAYS, STAGING_HOURS, sweepGenLeftovers } from '../src/gen/sweep.js'

const DAY = 86_400_000
const dirs: string[] = []
let dir: string
let storage: string
let db: DatabaseSync
let now: number

const file = async (name: string, ageDays: number): Promise<{ id: string; path: string }> => {
  const target = path.join(storage, 'media', `${name}.png`)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, 'x')
  const id = `f-${name}`
  db.prepare('INSERT INTO gen_files (id, path, name, mime, bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    id, target, `${name}.png`, 'image/png', 1, 'h', now - ageDays * DAY,
  )
  return { id, path: target }
}

const exists = async (target: string): Promise<boolean> => stat(target).then(() => true, () => false)

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-sweep-'))
  dirs.push(dir)
  storage = path.join(dir, 'storage')
  now = Date.now()
  db = new DatabaseSync(path.join(dir, 'test.db'))
  db.exec(`
    CREATE TABLE gen_files (id TEXT PRIMARY KEY, path TEXT, name TEXT, mime TEXT, bytes INTEGER, sha256 TEXT, item_id TEXT, order_id TEXT, created_at INTEGER NOT NULL);
    CREATE TABLE gen_jobs (id TEXT PRIMARY KEY, file_id TEXT, preview_file_id TEXT, cover_file_id TEXT, detail_file_id TEXT, small_file_id TEXT, preview_small_file_id TEXT, frame_thumb_file_id TEXT);
    CREATE TABLE mint_drafts (id TEXT PRIMARY KEY, files TEXT);
  `)
})

afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
})

describe('sweepGenLeftovers', () => {
  it('removes old unreferenced files but keeps every kind of live reference', async () => {
    const orphan = await file('orphan', ORPHAN_DAYS + 1)
    const fresh = await file('fresh', 1)
    const jobRef = await file('job-ref', ORPHAN_DAYS + 1)
    const draftRef = await file('draft-ref', ORPHAN_DAYS + 1)
    const sold = await file('sold', ORPHAN_DAYS + 1)
    db.prepare("INSERT INTO gen_jobs (id, detail_file_id) VALUES ('j1', ?)").run(jobRef.id)
    db.prepare('INSERT INTO mint_drafts (id, files) VALUES (?, ?)').run('d1', JSON.stringify([{ fileId: draftRef.id }]))
    db.prepare('UPDATE gen_files SET item_id = ? WHERE id = ?').run('item1', sold.id)

    const removed = await sweepGenLeftovers(db, storage, now)

    expect(removed).toBe(1)
    expect(await exists(orphan.path)).toBe(false)
    expect(db.prepare('SELECT id FROM gen_files WHERE id = ?').get(orphan.id)).toBeUndefined()
    for (const kept of [fresh, jobRef, draftRef, sold]) {
      expect(await exists(kept.path), kept.id).toBe(true)
      expect(db.prepare('SELECT id FROM gen_files WHERE id = ?').get(kept.id), kept.id).toBeDefined()
    }
  })

  it(`removes staging directories older than ${STAGING_HOURS} hours only`, async () => {
    const old = path.join(storage, 'staging', 'u1', 'old-token')
    const fresh = path.join(storage, 'staging', 'u1', 'new-token')
    await mkdir(old, { recursive: true })
    await mkdir(fresh, { recursive: true })
    await writeFile(path.join(old, 'a.bin'), 'x')
    const early = new Date(now - (STAGING_HOURS + 1) * 3_600_000)
    await utimes(old, early, early)
    const removed = await sweepGenLeftovers(db, storage, now)
    expect(removed).toBe(0)
    expect(await readdir(path.join(storage, 'staging', 'u1'))).toEqual(['new-token'])
  })
})
