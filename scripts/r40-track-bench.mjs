#!/usr/bin/env node
// In-process cost of recording: track() calls never touch disk until flush().
// Usage: node scripts/r40-track-bench.mjs [count]
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { Analytics } from '../apps/api/dist/analytics/service.js'
import { Db } from '../apps/api/dist/db.js'

const count = Number(process.argv[2] ?? 10_000)
const dir = await mkdtemp(path.join(os.tmpdir(), 'r40-track-'))
const db = new Db(path.join(dir, 'bench.db'))
const analytics = new Analytics(db)
const start = performance.now()
for (let i = 0; i < count; i += 1) analytics.track({ id: `u${i % 100}` }, 'page.view', { route: '/tasks' }, { path: '/tasks', device: 'desktop' })
const queued = performance.now()
analytics.flush()
const flushed = performance.now()
console.log(`${count} events: track ${(queued - start).toFixed(1)}ms (${((queued - start) / count).toFixed(4)}ms each), flush ${(flushed - queued).toFixed(1)}ms`)
db.close()
await rm(dir, { recursive: true, force: true })
