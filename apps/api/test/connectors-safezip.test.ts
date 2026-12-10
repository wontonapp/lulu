import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterEach, expect, it } from 'vitest'
import yazl from 'yazl'

import { safeExtractZip, safePath } from '../src/connectors/safe-zip.js'

const dirs: string[] = []
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }) })

async function zipOf(entries: { name: string; data?: string; mode?: number }[]): Promise<{ dir: string; archive: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-zip-'))
  dirs.push(dir)
  const archive = path.join(dir, 'a.zip')
  const zip = new yazl.ZipFile()
  for (const entry of entries) {
    if (entry.name.endsWith('/')) zip.addEmptyDirectory(entry.name, { mode: entry.mode ?? 0o040755 })
    else zip.addBuffer(Buffer.from(entry.data ?? ''), entry.name, { mode: entry.mode ?? 0o100644 })
  }
  await new Promise<void>((resolve, reject) => { zip.outputStream.pipe(require('node:fs').createWriteStream(archive)).on('close', resolve).on('error', reject); zip.end() })
  return { dir, archive }
}

it('extracts ordinary files and directories', async () => {
  const { dir, archive } = await zipOf([{ name: 'pkg/', mode: 0o040755 }, { name: 'pkg/a.txt', data: 'hello' }])
  await safeExtractZip(archive, path.join(dir, 'out'))
  expect(await readFile(path.join(dir, 'out/pkg/a.txt'), 'utf8')).toBe('hello')
})

it('rejects traversal, absolute paths, symlinks and FIFOs', async () => {
  const trav = await mkdtemp(path.join(os.tmpdir(), 'atelier-zip-'))
  dirs.push(trav)
  const travZip = path.join(trav, 'a.zip')
  await new Promise<void>((resolve, reject) => execFile('python3', ['-c', 'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("../escape.txt","x"); z.writestr("/abs.txt","x"); z.close()', travZip], (error) => error ? reject(error) : resolve()))
  await expect(safeExtractZip(travZip, path.join(trav, 'out'))).rejects.toMatchObject({ category: 'upstream_error' })
  for (const [label, entry] of [
    ['symlink', { name: 'link', data: '/tmp/x', mode: 0o120777 }],
    ['fifo', { name: 'pipe', data: '', mode: 0o010644 }],
  ] as const) {
    const { dir, archive } = await zipOf([entry])
    await expect(safeExtractZip(archive, path.join(dir, 'out')), label).rejects.toMatchObject({ category: 'upstream_error' })
  }
})

it('stops at entry and byte limits', async () => {
  const { dir, archive } = await zipOf([{ name: 'a', data: '12345' }, { name: 'b', data: '67890' }])
  await expect(safeExtractZip(archive, path.join(dir, 'out'), { entries: 1, fileBytes: 99, totalBytes: 99 })).rejects.toMatchObject({ category: 'upstream_error' })
  const { dir: d2, archive: a2 } = await zipOf([{ name: 'a', data: '12345' }])
  await expect(safeExtractZip(a2, path.join(d2, 'out'), { entries: 9, fileBytes: 4, totalBytes: 99 })).rejects.toMatchObject({ category: 'upstream_error' })
})


it('does not let normalize hide dot segments or unsafe separators', () => {
  for (const name of ['a/../b', 'a/./b', './a', 'a/b/..', 'a\\b/../c', 'a\0b/../c', `${'a/'.repeat(200)}${'../'.repeat(200)}c`]) {
    expect(() => safePath(name), name).toThrow(/不合法|太长/)
  }
  expect(safePath('pkg/')).toBe('pkg')
  expect(safePath('pkg/a.txt')).toBe('pkg/a.txt')
})
