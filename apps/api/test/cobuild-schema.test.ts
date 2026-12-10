import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ensureCobuildSchema } from '../src/cobuild/schema.js'
import { Db } from '../src/db.js'

let dir: string
let db: Db

function user(id: string, system: string | null = null): void {
  db.raw
    .prepare("INSERT INTO users (id, username, display_name, email, role, quota, system_kind) VALUES (?, ?, ?, ?, 'member', '{}', ?)")
    .run(id, id, id, `${id}@x`, system)
}

function build(id: string, status = 'draft'): void {
  db.raw
    .prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, created_at, updated_at) VALUES (?, ?, '', 'long', 0, ?, 0, 0)")
    .run(id, id, status)
}

function card(id: string, buildId: string, type = 'feature'): void {
  db.raw
    .prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, created_at) VALUES (?, ?, 'u0', ?, 't', 'g', 'a', 0)")
    .run(id, buildId, type)
}

function claim(id: string, buildId: string, cardId: string, userId: string): void {
  db.raw
    .prepare('INSERT INTO cobuild_claims (id, build_id, card_id, user_id, side_task_id, base_commit, claimed_at, deadline_at) VALUES (?, ?, ?, ?, ?, ?, 0, 1)')
    .run(id, buildId, cardId, userId, `task-${id}`, 'base')
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'cobuild-schema-'))
  db = new Db(path.join(dir, 'db.sqlite'))
  for (let i = 0; i < 9; i += 1) user(`u${i}`)
})

afterAll(async () => {
  db.close()
  await rm(dir, { recursive: true, force: true })
})

describe('cobuild schema', () => {
  it('defaults the live cap to three and enforces it on insert and update', () => {
    const live = db.raw.prepare("SELECT value FROM meta WHERE key = 'cobuild_max_live'").get() as { value: string } | undefined
    expect(live?.value).toBe('3')
    for (let i = 0; i < 3; i += 1) build(`b${i}`, 'live')
    expect(() => build('b3', 'live')).toThrow(/live_cap/)
    build('b4')
    expect(() => db.raw.prepare("UPDATE cobuilds SET status = 'live' WHERE id = 'b4'").run()).toThrow(/live_cap/)
  })

  it('allows one active claim per build and three per user', () => {
    build('c1')
    card('c1a', 'c1')
    card('c1b', 'c1')
    card('c1c', 'c1')
    claim('k1', 'c1', 'c1a', 'u0')
    expect(() => claim('k2', 'c1', 'c1b', 'u0')).toThrow(/UNIQUE|claim_cap/)
    claim('k3', 'c1', 'c1b', 'u1')
    expect(() => claim('k4', 'c1', 'c1c', 'u1')).toThrow(/UNIQUE|claim_cap/)
  })

  it('caps active claims across builds at three', () => {
    for (const b of ['c2', 'c3']) {
      build(b)
      card(`${b}a`, b)
      claim(`x-${b}`, b, `${b}a`, 'u0')
    }
    build('c4')
    card('c4a', 'c4')
    expect(() => claim('x3', 'c4', 'c4a', 'u0')).toThrow(/claim_cap/)
  })

  it('allows five claims on a contest and rejects a sixth', () => {
    build('c5')
    card('c5a', 'c5', 'contest')
    for (let i = 0; i < 5; i += 1) claim(`y${i}`, 'c5', 'c5a', `u${i + 1}`)
    expect(() => claim('y6', 'c5', 'c5a', 'u7')).toThrow(/contest_full/)
  })

  it('rejects claims on a trial card', () => {
    build('c6')
    card('c6a', 'c6', 'trial')
    expect(() => claim('z1', 'c6', 'c6a', 'u8')).toThrow(/trial_not_claimable/)
  })

  it('keeps system kinds unique', () => {
    user('official1', 'official_lulu')
    expect(() => user('official2', 'official_lulu')).toThrow(/UNIQUE/)
  })

  it('adds the new columns to an old cobuild database without losing rows', () => {
    build('old')
    db.raw.exec('ALTER TABLE cobuilds DROP COLUMN hall_next')
    db.raw.exec('ALTER TABLE cobuild_submissions DROP COLUMN check_detail')
    ensureCobuildSchema(db.raw)
    expect((db.raw.prepare('SELECT title FROM cobuilds WHERE id = ?').get('old') as { title: string }).title).toBe('old')
    const buildCols = db.raw.prepare('PRAGMA table_info(cobuilds)').all() as unknown as { name: string }[]
    const submissionCols = db.raw.prepare('PRAGMA table_info(cobuild_submissions)').all() as unknown as { name: string }[]
    expect(buildCols.some((col) => col.name === 'hall_next')).toBe(true)
    expect(submissionCols.some((col) => col.name === 'check_detail')).toBe(true)
  })
})
