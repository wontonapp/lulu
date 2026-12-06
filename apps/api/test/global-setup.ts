import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * One private temp root per suite run. Other agents share TMPDIR and their
 * teardown cannot know which dirs appeared during our run, so a flat shared
 * directory loses files mid-test.
 */
export default async function setup(): Promise<() => Promise<void>> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'zrun-'))
  process.env.TMPDIR = root
  process.env.TMP = root
  process.env.TEMP = root
  return async () => {
    await rm(root, { recursive: true, force: true }).catch(() => undefined)
  }
}
