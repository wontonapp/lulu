import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Harness, KEY, sandboxRuntime, startHarness } from './harness.ts'

let harness: Harness | undefined
beforeAll(async () => {
  if (await sandboxRuntime()) harness = await startHarness(60_000)
}, 120_000)
afterAll(async () => {
  await harness?.close()
}, 120_000)

async function post(body: Buffer, name: string, to?: string): Promise<Response> {
  return fetch(`${harness!.url}/office/convert?name=${encodeURIComponent(name)}${to ? `&to=${to}` : ''}`, {
    method: 'POST',
    headers: { 'x-sandbox-key': KEY, 'content-type': 'application/octet-stream' },
    body,
  })
}

describe('POST /office/convert', () => {
  it('returns a PDF for a real spreadsheet', async () => {
    if (!harness) return
    const source = await readFile(path.join(import.meta.dirname, '../../../apps/api/test/fixtures/office.xlsx'))
    const response = await post(source, 'a.xlsx')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-')
  }, 120_000)

  it('returns tab-separated text in txt mode', async () => {
    if (!harness) return
    const source = await readFile(path.join(import.meta.dirname, '../../../apps/api/test/fixtures/office.xlsx'))
    const response = await post(source, 'a.xlsx', 'txt')
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('云雀')
  }, 120_000)

  it('refuses extensions outside the office whitelist', async () => {
    if (!harness) return
    const response = await post(Buffer.from('PK'), 'a.zip')
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe('invalid_input')
  })

  it('still returns something for garbage that LibreOffice guesses at', async () => {
    if (!harness) return
    const response = await post(Buffer.from('not really a docx'), 'broken.docx')
    expect(response.status).toBe(200)
    expect(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-')
  }, 120_000)

  it('reports an encrypted document as unopenable without host paths', async () => {
    if (!harness) return
    const source = await readFile(path.join(import.meta.dirname, '../../../apps/api/test/fixtures/加密-进货单.pdf'))
    const response = await post(source, 'locked.pdf', 'txt')
    expect(response.status).toBe(422)
    const body = (await response.json()).error as { code: string; message: string }
    expect(body.code).toBe('unopenable')
    expect(body.message).not.toContain('/tmp/office-')
  }, 120_000)
})
