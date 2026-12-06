import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { officeExt, officeText, sniffOffice } from '../src/office.js'

const dirs: string[] = []
async function temp(name: string, bytes: Buffer): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-sniff-'))
  dirs.push(dir)
  const file = path.join(dir, name)
  await writeFile(file, bytes)
  return file
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})


describe('office text extraction', () => {
  it('flags office and pdf extensions', () => {
    expect(officeExt('a.xlsx')).toBe(true)
    expect(officeExt('a.DOCX')).toBe(true)
    expect(officeExt('a.pdf')).toBe(true)
    expect(officeExt('a.md')).toBe(false)
  })

  it('rejects random bytes renamed to an office extension before conversion', async () => {
    expect(await sniffOffice(await temp('坏.docx', Buffer.from('nope nope nope')))).toBe('bad')
    expect(await sniffOffice(await temp('空.xlsx', Buffer.alloc(0)))).toBe('bad')
    expect(await sniffOffice(await temp('坏.pdf', Buffer.from('not a pdf')))).toBe('bad')
  })

  it('accepts real container signatures, including encrypted Office (OLE)', async () => {
    expect(await sniffOffice(await temp('zip.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2])))).toBe('ok')
    expect(await sniffOffice(await temp('enc.xlsx', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])))).toBe('ok')
    expect(await sniffOffice(await temp('x.pdf', Buffer.from('%PDF-1.7')))).toBe('ok')
    expect(await sniffOffice(await temp('说明.md', Buffer.from('# hi')))).toBe('unknown')
  })

  it('turns a spreadsheet into readable, tab-separated rows through sandboxd', async () => {
    const key = process.env.TEST_EXEC_KEY ?? (await readFile(path.resolve(import.meta.dirname, '../../../secrets/exec.key'), 'utf8').catch(() => '')).trim()
    const url = process.env.TEST_EXEC_URL ?? 'http://127.0.0.1:3022'
    if (key === '') { console.warn('office text test skipped: no exec key in this checkout'); return }
    const up = await fetch(`${url}/healthz`, { headers: { 'x-sandbox-key': key } }).then((r) => r.ok, () => false)
    if (!up) { console.warn('office text test skipped: sandboxd not reachable'); return }
    const text = await officeText(path.join(import.meta.dirname, 'fixtures', 'office.xlsx'), url, key)
    expect(text).toContain('云雀')
    expect(text).toContain('128k')
  }, 60_000)
})
