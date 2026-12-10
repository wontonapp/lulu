import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, it } from 'vitest'

const DIR = path.join(import.meta.dirname, '../src/connectors')
const INTERNAL: Record<string, true> = { 'stdio-transport.ts': true }

async function sources(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await sources(full))
    else if (entry.name.endsWith('.ts')) out.push(full)
  }
  return out
}

it('keeps every connector network call behind the egress module', async () => {
  const offenders: string[] = []
  for (const file of await sources(DIR)) {
    const name = path.relative(DIR, file)
    if (name === 'egress-fetch.ts' || INTERNAL[name]) continue
    const text = await readFile(file, 'utf8')
    // service.ts reaches sandboxd, never the network; its execUrl calls are the only allowance.
    const scanned = name === 'service.ts' ? text.split('\n').filter((line) => !line.includes('config.execUrl')).join('\n') : text
    if (/(?<![.#\w])fetch\(|from 'undici'|from 'node:https?/.test(scanned)) offenders.push(name)
  }
  expect(offenders).toEqual([])
})
