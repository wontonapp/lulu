import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../../..')
const PERSONA = /王姐|老周|小王|小李|小陈|请她|请他|让她|给她|告诉她/

async function sources(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await sources(full)))
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

/** Comments may mention test personas; user-visible copy may not. */

describe('user-facing copy', () => {
  it('never leaks test personas or third-person pronouns', async () => {
    const files = [
      ...(await sources(path.join(root, 'apps'))).filter((file) => path.relative(root, file).split(path.sep).includes('src')),
      ...(await sources(path.join(root, 'packages'))).filter((file) => path.relative(root, file).split(path.sep).includes('src')),
    ]
    expect(files.length).toBeGreaterThan(20)

    const hits: string[] = []
    for (const file of files) {
      const text = (await readFile(file, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(?<!:)\/\/[^\n]*/g, '')
      if (!PERSONA.test(text)) continue
      text.split('\n').forEach((line, index) => {
        const match = PERSONA.exec(line)
        if (match) hits.push(`${path.relative(root, file)}:${index + 1}: ${match[0]} — ${line.trim()}`)
      })
    }
    expect(hits, hits.join('\n')).toEqual([])
  })
})
