import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = path.resolve(import.meta.dirname, '../../../scripts/keep-web-assets.sh')
const dirs: string[] = []

async function workspace() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'asset-keep-'))
  dirs.push(dir)
  const assets = path.join(dir, 'dist', 'assets')
  await mkdir(assets, { recursive: true })
  return { dir, assets, archive: path.join(dir, 'archive') }
}

function run(action: string, archive: string, assets: string) {
  execFileSync('bash', [SCRIPT, action, archive, assets])
}

afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe('web asset archive', () => {
  it('puts files a new build deleted back and keeps the new ones', async () => {
    const { archive, assets } = await workspace()
    await writeFile(path.join(assets, 'old-hash.js'), 'old')
    run('save', archive, assets)
    await rm(path.join(assets, 'old-hash.js'))
    await writeFile(path.join(assets, 'new-hash.js'), 'new')
    run('restore', archive, assets)

    expect(await readFile(path.join(assets, 'old-hash.js'), 'utf8')).toBe('old')
    expect(await readFile(path.join(assets, 'new-hash.js'), 'utf8')).toBe('new')
  })

  it('does not overwrite a file the new build wrote', async () => {
    const { archive, assets } = await workspace()
    await writeFile(path.join(assets, 'same.js'), 'old')
    run('save', archive, assets)
    await writeFile(path.join(assets, 'same.js'), 'new')
    run('restore', archive, assets)
    expect(await readFile(path.join(assets, 'same.js'), 'utf8')).toBe('new')
  })

  it('runs the build command from a clean environment and archives around it', async () => {
    const { dir, archive, assets } = await workspace()
    await writeFile(path.join(assets, 'old-hash.js'), 'old')
    const record = path.join(dir, 'called.txt')
    const npm = path.join(dir, 'fake-npm')
    await writeFile(npm, `#!/bin/sh\nprintf '%s\\n' "$@" > ${record}\nprintf 'new' > dist/assets/new-hash.js\n`)
    await chmod(npm, 0o755)
    execFileSync('env', ['-i', 'PATH=/usr/bin:/bin', 'bash', SCRIPT, 'build', archive, assets, '--', npm, 'run', 'build', '-w', '@cellar/web'], { cwd: dir })

    expect((await readFile(record, 'utf8')).trim().split('\n')).toEqual(['run', 'build', '-w', '@cellar/web'])
    expect(await readFile(path.join(assets, 'old-hash.js'), 'utf8')).toBe('old')
    expect(await readFile(path.join(assets, 'new-hash.js'), 'utf8')).toBe('new')
  })

  it('restores before propagating a failed build', async () => {
    const { dir, archive, assets } = await workspace()
    await writeFile(path.join(assets, 'old-hash.js'), 'old')
    const npm = path.join(dir, 'fake-npm')
    await writeFile(npm, '#!/bin/sh\nexit 3\n')
    await chmod(npm, 0o755)
    let code = 0
    try {
      execFileSync('bash', [SCRIPT, 'build', archive, assets, '--', npm, 'run', 'build'], { cwd: dir })
    } catch (failure) {
      code = (failure as { status?: number }).status ?? 0
    }
    expect(code).toBe(3)
    expect(await readFile(path.join(assets, 'old-hash.js'), 'utf8')).toBe('old')
  })

  it('drops archived files older than a week', async () => {
    const { archive, assets } = await workspace()
    await writeFile(path.join(assets, 'week-old.js'), 'old')
    run('save', archive, assets)
    const stale = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    await utimes(path.join(archive, 'week-old.js'), stale, stale)
    await rm(path.join(assets, 'week-old.js'))
    run('restore', archive, assets)
    await expect(readFile(path.join(assets, 'week-old.js'))).rejects.toThrow()
  })
})
