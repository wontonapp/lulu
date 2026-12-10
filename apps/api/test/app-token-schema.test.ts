import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, describe, expect, it } from 'vitest'

import { Db } from '../src/db.js'

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('app token schema', () => {
  it('adds the key ring to a version 11 database', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-jwks-migrate-'))
    dirs.push(dir)
    const file = path.join(dir, 'old.db')
    const old = new DatabaseSync(file)
    old.exec('PRAGMA user_version = 11')
    old.close()

    const db = new Db(file)
    const table = db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ba_jwks'").get()
    expect(table).toBeTruthy()
    db.close()
  })
})
