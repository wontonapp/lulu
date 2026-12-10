import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { compare, compareRecords, fingerprint, RECORD, statements, verify, version } from '../scripts/schema-fingerprint.mjs'

const dirs: string[] = []

async function fakeSource(sql: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'schema-fp-'))
  dirs.push(dir)
  await writeFile(path.join(dir, 'fake.ts'), `const SCHEMA = \`\n${sql}\n\`\nconst other = 'SELECT 1 FROM nothing'\nexport const SCHEMA_VERSION = 2\n`)
  return dir
}

afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe('schema fingerprint', () => {
  it('records the checked-in schema under the current version', async () => {
    const record = JSON.parse(await readFile(RECORD, 'utf8')) as Record<string, string>
    const result = compare(record, version(), fingerprint())
    expect(result.ok, result.ok ? '' : result.message).toBe(true)
  })

  it('only hashes DDL, normalized', async () => {
    const one = await fakeSource('CREATE TABLE IF NOT EXISTS a (\n id TEXT\n)')
    const two = await fakeSource('create table if not exists a ( id text );')
    expect(fingerprint(one)).toBe(fingerprint(two))
    const dir = await fakeSource("const NOISE = 'SELECT 1'")
    expect(statements(dir)).toEqual([])
  })

  it('fails with instructions when DDL changed without a version bump', async () => {
    const dir = await fakeSource('CREATE TABLE a (id TEXT)')
    const result = compare({ 2: 'stale' }, 2, fingerprint(dir))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain('SCHEMA_VERSION')
      expect(result.message).toContain('加一')
      expect(result.message).toContain('老库升级测试')
    }
  })

  it('fails when the bumped version has no record yet', async () => {
    const result = compare({ 1: 'x' }, 2, 'y')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('没有指纹记录')
  })

  it('rejects a version whose recorded fingerprint differs from atelier', () => {
    const result = compareRecords({ 4: 'old', 5: 'atelier-5' }, { 4: 'old', 5: 'branch-5', 6: 'six' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain('5')
      expect(result.message).toContain('升')
      expect(result.message).toContain('SCHEMA_VERSION')
    }
  })

  it('accepts appending a version', () => {
    expect(compareRecords({ 5: 'atelier-5' }, { 5: 'atelier-5', 6: 'six' }).ok).toBe(true)
  })

  it('rejects dropping a version atelier already has', () => {
    const result = compareRecords({ 4: 'four', 5: 'five' }, { 4: 'four' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('5')
  })

  it('passes when the current fingerprint matches', async () => {
    expect(compare({ 2: 'same' }, 2, 'same').ok).toBe(true)
  })
})

it('verify() accepts the working tree', () => {
  const result = verify()
  expect(result.ok, result.ok ? '' : result.message).toBe(true)
})
