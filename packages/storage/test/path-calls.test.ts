import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../../..')
const DIRS = ['packages/storage/src', 'apps/api/src']

async function sources(): Promise<{ file: string; source: string }[]> {
  const out: { file: string; source: string }[] = []
  for (const dir of DIRS) {
    for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
      if (!entry.isFile() || !/\.ts$/.test(entry.name)) continue
      const file = `${dir}/${entry.name}`
      out.push({ file, source: await readFile(path.join(root, file), 'utf8') })
    }
  }
  return out
}

const ALLOWED_STREAMS = new Set([
  'packages/storage/src/files.ts:readStream(target: string)',
  'apps/api/src/storage/index.ts:safeStream',
  'apps/api/src/storage/index.ts:readStream(pdf)',
  'apps/api/src/storage/index.ts:readStream(rendered.file)',
])

describe('task-tree file access', () => {
  it('pins task-tree reads and copies instead of trusting a path', async () => {
    for (const { file, source } of await sources()) {
      if (file === 'packages/storage/src/safe.ts') continue
      for (const match of source.matchAll(/\b(?:readStream|cp|copyFile)\(/g)) {
        const line = source.slice(match.index, source.indexOf('\n', match.index))
        if (match[0] === 'readStream(') {
          const literal = /readStream\(([^)]*)\)/.exec(line)?.[1] ?? ''
          const key = `${file}:${literal === 'target: string' ? 'readStream(target: string)' : line.includes('safeStream') ? 'safeStream' : `readStream(${literal})`}`
          if (ALLOWED_STREAMS.has(key)) continue
          // Streams of API-owned files (cache, artifacts) may stay by path.
          expect(line, `${file}: ${line.trim()}`).toMatch(/safeStream|readStream\((?:pdf|rendered\.file|cache)|\/proc\/self\/fd/)
          continue
        }
        if (file === 'packages/storage/src/copy.ts') continue
        if (file === 'packages/storage/src/layout.ts' && /mergeDir|copyFile/.test(line)) continue
        if (file === 'apps/api/src/auth.ts') continue
        expect(line, `${file}: ${line.trim()}`).toMatch(/\/proc\/self\/fd|safe|openBeneath/)
      }
    }
  })

  it('uses the pinned helpers in the core file paths', async () => {
    for (const file of [
      'packages/storage/src/files.ts',
      'packages/storage/src/versions.ts',
      'packages/storage/src/deliverables.ts',
      'apps/api/src/storage/index.ts',
      'apps/api/src/preview.ts',
      'apps/api/src/export.ts',
      'apps/api/src/tasks.ts',
      'apps/api/src/paths.ts',
    ]) {
      expect(await readFile(path.join(root, file), 'utf8'), file).toMatch(/openRoot|openBeneath|copyTreeSafe/)
    }
  })
})
