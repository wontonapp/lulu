import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanLogs, convertible, readProduced } from '../src/office.js'

const dirs: string[] = []
async function dir(): Promise<string> {
  const made = await mkdtemp(path.join(os.tmpdir(), 'office-test-'))
  dirs.push(made)
  return made
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((made) => rm(made, { recursive: true, force: true })))
})

describe('office conversion guards', () => {
  it('accepts only document extensions', () => {
    for (const name of ['a.docx', 'a.XLSX', 'a.pptx', 'a.odt', 'a.pdf']) expect(convertible(name)).toBe(true)
    for (const name of ['a.zip', 'a.sh', 'a', 'a.exe']) expect(convertible(name)).toBe(false)
  })

  it('reads the one expected regular file', async () => {
    const out = await dir()
    await writeFile(path.join(out, 'source.pdf'), Buffer.from('%PDF-1.7 body'))
    await expect(readProduced(out, 'source.pdf')).resolves.toEqual(Buffer.from('%PDF-1.7 body'))
  })

  it('rejects a symlink in /out that points at a host file', async () => {
    const out = await dir()
    const outside = await dir()
    await writeFile(path.join(outside, 'secret'), 'not a pdf')
    await symlink(path.join(outside, 'secret'), path.join(out, 'source.pdf'))
    await expect(readProduced(out, 'source.pdf')).rejects.toMatchObject({ code: 'unopenable' })
  })

  it('rejects a file without the PDF magic', async () => {
    const out = await dir()
    await writeFile(path.join(out, 'source.pdf'), 'plain text')
    await expect(readProduced(out, 'source.pdf')).rejects.toMatchObject({ code: 'unopenable' })
  })

  it('rejects an oversized output', async () => {
    const out = await dir()
    await writeFile(path.join(out, 'source.pdf'), Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(256)]))
    await expect(readProduced(out, 'source.pdf', 100)).rejects.toMatchObject({ code: 'unopenable' })
  })

  it('strips docker multiplex headers from logs', () => {
    const frame = (text: string): Buffer => Buffer.concat([Buffer.from([1, 0, 0, 0, 0, 0, 0, text.length]), Buffer.from(text)])
    const raw = Buffer.concat([frame('one\n'), frame('two\n')])
    expect(cleanLogs(raw, '/tmp/office-x/')).toBe('one\ntwo')
  })
})
