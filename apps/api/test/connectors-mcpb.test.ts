import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterEach, expect, it } from 'vitest'

import { stageMcpb } from '../src/connectors/mcpb.js'

const run = promisify(execFile)
const dirs: string[] = []
const servers: Server[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function bundle(manifest: Record<string, unknown>): Promise<{ file: string; sha: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mcpb-test-'))
  dirs.push(root)
  const pkg = path.join(root, 'pkg')
  await mkdir(path.join(pkg, 'server'), { recursive: true })
  await writeFile(path.join(pkg, 'manifest.json'), JSON.stringify(manifest))
  await writeFile(path.join(pkg, 'server', 'index.js'), 'console.log(1)')
  const file = path.join(root, 'pkg.mcpb')
  await run('zip', ['-qr', file, '.'], { cwd: pkg })
  const sha = createHash('sha256').update(await readFile(file)).digest('hex')
  return { file, sha }
}

async function serve(file: string): Promise<string> {
  const server = createServer(async (_request, response) => response.end(await readFile(file)))
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/pkg.mcpb`
}

const manifest = {
  manifest_version: '0.3',
  name: 'demo',
  version: '1.0.0',
  server: {
    type: 'node',
    entry_point: 'server/index.js',
    mcp_config: { env: { KEY: '${user_config.key}' } },
  },
  user_config: { key: { title: '密钥', sensitive: true, required: true } },
}

async function dirs2(): Promise<{ dataDir: string; home: string }> {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'mcpb-data-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'mcpb-home-'))
  dirs.push(dataDir, home)
  return { dataDir, home }
}

it('verifies, unpacks and maps user_config', async () => {
  const { dataDir, home } = await dirs2()
  const { file, sha } = await bundle(manifest)
  const staged = await stageMcpb({ url: await serve(file), sha256: sha, dataDir, home, previewId: 'p1', proxy: '', allowPrivate: true })
  expect(staged.command).toContain('node /home/.connectors/p1/server/index.js')
  expect(staged.env.KEY).toBe('${key}')
  expect(staged.fields).toMatchObject([{ key: 'key', required: true, secret: true }])
})

it('rejects a wrong hash and an escaping entry point', async () => {
  const { dataDir, home } = await dirs2()
  const { file } = await bundle(manifest)
  const url = await serve(file)
  await expect(stageMcpb({ url, sha256: '0'.repeat(64), dataDir, home, previewId: 'p1', proxy: '', allowPrivate: true })).rejects.toThrow('SHA-256')

  const bad = await bundle({ ...manifest, server: { type: 'node', entry_point: '../x.js' } })
  await expect(stageMcpb({ url: await serve(bad.file), sha256: bad.sha, dataDir, home, previewId: 'p2', proxy: '', allowPrivate: true })).rejects.toThrow('入口')
})
