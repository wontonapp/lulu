import { readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'

const HOUR = 3_600_000

/** tus chunks (and `.json` sidecars) that no client came back for. */
export async function sweepTus(root: string, now = Date.now()): Promise<number> {
  const dir = path.join(root, 'tmp', 'tus')
  const names = await readdir(dir).catch(() => [] as string[])
  let removed = 0
  for (const id of new Set(names.map((name) => name.replace(/\.json$/, '')))) {
    const data = path.join(dir, id)
    const meta = `${data}.json`
    const newest = Math.max(
      (await stat(data).catch(() => null))?.mtimeMs ?? 0,
      (await stat(meta).catch(() => null))?.mtimeMs ?? 0,
    )
    if (newest > 0 && newest < now - 24 * HOUR) {
      await rm(data, { force: true })
      await rm(meta, { force: true })
      removed += 1
    }
  }
  return removed
}

/** Half-written atomic uploads from a killed process. */
export async function sweepParts(root: string, now = Date.now()): Promise<number> {
  const users = path.join(root, 'users')
  let removed = 0
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const target = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(target)
        continue
      }
      if (!/\.\d+\.\d+\.part$/.test(entry.name)) continue
      const info = await stat(target).catch(() => null)
      if (info && info.mtimeMs < now - HOUR) {
        await rm(target, { force: true })
        removed += 1
      }
    }
  }
  await walk(users)
  return removed
}

export async function hasUploadTemps(root: string): Promise<boolean> {
  const tus = await readdir(path.join(root, 'tmp', 'tus')).catch(() => [])
  return tus.length > 0
}
