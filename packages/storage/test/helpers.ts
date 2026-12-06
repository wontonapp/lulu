import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach } from 'vitest'

import { Storage } from '../src/layout.js'

const roots: string[] = []

export async function makeStorage(): Promise<Storage> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-storage-'))
  roots.push(root)
  const storage = new Storage({ root })
  await storage.init()
  return storage
}

/** Writes `rel` under `dir`, creating parents. */
export async function sampleFile(dir: string, rel: string, content = 'hello'): Promise<string> {
  const target = path.join(dir, rel)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, content)
  return target
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
