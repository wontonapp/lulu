import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import type { Db } from '../src/db.js'
import { Paths } from '../src/paths.js'
import type { PageRow } from '../src/pages/schema.js'
import { PreviewPublisher } from '../src/preview.js'

let root: string
let outside: string
let paths: Paths
let config: ApiConfig
let page: PageRow | undefined
let versions: { version: number; bytes: number }[]
let publisher: PreviewPublisher

const db = {
  task: () => ({ id: 't1', user_id: 'u1', title: '页面' }),
  pageByTask: () => page,
  pageVersion: (_id: string, version: number) => {
    const row = versions.find((one) => one.version === version)
    return row && { ...row, created_at: 0, manifest_json: null, round_id: null, status: 'final', content_hash: null, attempts: 0, restored_from: null }
  },
  insertPage: (row: PageRow) => {
    page = row
  },
  updatePage: (_id: string, change: { title?: string }) => {
    if (page && change.title) page.title = change.title
  },
  appendPageVersion: (row: { version: number; bytes: number }, _current: number, _expected?: number, title?: string) => {
    versions.push(row)
    if (page) {
      page.current_version = row.version
      if (title) page.title = title
    }
  },
  page: () => page,
  sharesFor: () => [],
} as unknown as Db

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'r34-publish-'))
  outside = await mkdtemp(path.join(os.tmpdir(), 'r34-publish-out-'))
  versions = []
  page = undefined
  config = { storageRoot: root, artifactsDir: path.join(root, 'artifacts'), previewMapPath: path.join(root, 'map.json'), previewSecret: 's', previewPublicOrigin: 'http://127.0.0.1:3027', previewTtlSeconds: 60 } as ApiConfig
  paths = new Paths(config)
  publisher = new PreviewPublisher(config, paths, db)
  await paths.ensure('u1', 't1')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

async function publicFile(rel: string, body: string): Promise<void> {
  const target = path.join(paths.task('u1', 't1'), 'public', rel)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, body)
}

describe('preview publishing', () => {
  it('copies regular files and skips symlinks, versioning each publish', async () => {
    await publicFile('index.html', '<title>第一页</title><p>ok</p>')
    await publicFile('css/a.css', 'body{}')
    await writeFile(path.join(outside, 'secret.txt'), 'HOST')
    await symlink(path.join(outside, 'secret.txt'), path.join(paths.task('u1', 't1'), 'public', 'link.txt'))

    const first = await publisher.publish('u1', 't1')
    expect(first.version).toBe(1)
    expect(await readdir(path.join(config.artifactsDir, 'pages', first.page.id, 'v1'))).toEqual(['css', 'index.html'])
    expect(await readdir(path.join(config.artifactsDir, 'pages', first.page.id, 'v1', 'css'))).toEqual(['a.css'])
    expect(page?.title).toBe('第一页')

    await publicFile('second.html', '<p>two</p>')
    const second = await publisher.publish('u1', 't1')
    expect(second.version).toBe(2)
    expect(await readdir(path.join(config.artifactsDir, 'pages', page!.id, 'v2'))).toEqual(['css', 'index.html', 'second.html'])
    expect(versions.map((row) => row.version)).toEqual([1, 2])
  })

  it('refuses an invalid manifest and leaves no version behind', async () => {
    await publicFile('index.html', '<p>ok</p>')
    await publicFile('.artifact.json', JSON.stringify({ capabilities: { network: { origins: ['http://example.com'] } } }))
    await expect(publisher.publish('u1', 't1')).rejects.toThrow(/\.artifact\.json/)
    const id = page!.id
    expect(await readdir(path.join(config.artifactsDir, 'pages', id)).catch(() => [])).toEqual([])
    expect(versions).toEqual([])
  })

  it('a missing public directory is an error, not an empty page', async () => {
    await rm(path.join(paths.task('u1', 't1'), 'public'), { recursive: true, force: true })
    await expect(publisher.publish('u1', 't1')).rejects.toBeTruthy()
  })
})
