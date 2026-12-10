import { chmod, lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { copyOne, copyTreeSafe } from './copy.js'
import { mimeOf } from './files.js'
import { cleanRel } from './layout.js'
import { relativeInside } from './safe.js'
import type { Deliverable } from './types.js'

export interface Manifest {
  taskId: string
  createdAt: string
  items: Deliverable[]
}

/**
 * Immutable copies of the named task paths under `deliverables/<taskId>`.
 * Files become 0444, directories 0555, and every item lands in the manifest.
 */
export async function publishDeliverables(
  taskDir: string,
  deliverableDir: string,
  taskId: string,
  relPaths: string[],
): Promise<Manifest> {
  if (relPaths.length === 0) throw new Error('no deliverable paths given')
  await mkdir(deliverableDir, { recursive: true })
  const base = await realpath(taskDir)
   const items: Deliverable[] = []
  for (const raw of relPaths) {
    const rel = cleanRel(raw)
    if (rel === '') continue
    const source = path.join(taskDir, rel)
    const real = await realpath(source).catch(() => '')
    const sourceRel = real ? relativeInside(base, real) : null
    if (!real || sourceRel === null || sourceRel === '') {
      console.warn(`[deliverables] skip ${rel}: points outside the task`)
      continue
    }
    const info = await lstat(real).catch(() => null)
    if (!info) continue
    let target = path.join(deliverableDir, rel)
    for (let n = 2; await stat(target).then(() => true, () => false); n += 1) {
      target = path.join(deliverableDir, rel.replace(/(\.[^./]+)?$/, ` (${n})$1`))
    }
    if (info.isDirectory()) {
      const skipped: string[] = []
      await copyTreeSafe(real, target, {
        exclude: ['.versions', '.trash'],
        skipLinks: true,
        dirMode: 0o755,
        fileMode: 0o444,
        onSkip: (source) => skipped.push(path.relative(base, source).split(path.sep).join('/')),
      })
      if (skipped.length) console.warn(`[deliverables] skipped links: ${skipped.join(', ')}`)
    } else {
      await mkdir(path.dirname(target), { recursive: true })
      await copyOne(real, target, { fileMode: 0o444 })
    }
    items.push({
      path: path.relative(deliverableDir, target).split(path.sep).join('/'),
      name: path.basename(target),
      size: info.isDirectory() ? 0 : info.size,
      mime: info.isDirectory() ? 'inode/directory' : mimeOf(target),
      createdAt: new Date().toISOString(),
    })
  }
  const manifestPath = path.join(deliverableDir, 'manifest.json')
  await chmod(manifestPath, 0o644).catch(() => undefined)
  const existing = await readItems(manifestPath)
  const manifest: Manifest = {
    taskId,
    createdAt: new Date().toISOString(),
    items: [...existing, ...items],
  }
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  await chmod(manifestPath, 0o444).catch(() => undefined)
  return manifest
}

async function readItems(target: string): Promise<Deliverable[]> {
  const raw = await readFile(target, 'utf8').catch(() => '')
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as Manifest
    return Array.isArray(parsed.items) ? parsed.items : []
  } catch {
    return []
  }
}

export async function listDeliverables(deliverableDir: string): Promise<Deliverable[]> {
  return readItems(path.join(deliverableDir, 'manifest.json'))
}
