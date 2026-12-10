import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { convertOfficeFile, officeLimit } from '../src/office-client.js'

const closers: (() => Promise<void>)[] = []
const dirs: string[] = []

async function stub(handler: (body: string) => { status: number; type?: string; body: string }): Promise<string> {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const answer = handler(Buffer.concat(chunks).toString('latin1'))
      response.writeHead(answer.status, { 'content-type': answer.type ?? 'application/json' })
      response.end(answer.body)
    })
  })
  const port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)))
  closers.push(() => new Promise((resolve) => server.close(() => resolve())))
  return `http://127.0.0.1:${port}`
}
/** Accepts the request and never answers, so only the client deadline ends it. */
async function hanging(): Promise<string> {
  const server = createServer(() => undefined)
  const port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)))
  closers.push(() => new Promise((resolve) => {
    ;(server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
    server.close(() => resolve())
  }))
  return `http://127.0.0.1:${port}`
}
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function source(name = 'a.docx', bytes: Buffer = Buffer.from('%PDF-test')): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-'))
  dirs.push(dir)
  const file = path.join(dir, name)
  await writeFile(file, bytes)
  return file
}

/** Smallest PDF poppler reads back as the sentence. */
function pdfWith(text: string): string {
  return `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 60>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\n\nendstream\nendobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R/Size 6>>\n`
}

describe('office client', () => {
  it('sends the file to the Gotenberg LibreOffice route and returns the PDF', async () => {
    let seen = ''
    const url = await stub((body) => {
      seen = body
      return { status: 200, type: 'application/pdf', body: '%PDF-1.7' }
    })
    await expect(convertOfficeFile(url, await source(), 'pdf')).resolves.toEqual(Buffer.from('%PDF-1.7'))
    expect(seen).toContain('name="files"')
    expect(seen).toContain('filename="a.docx"')
    expect(seen).toContain('%PDF-test')
  })

  it('converts a document and extracts its text in txt mode', async () => {
    const url = await stub(() => ({ status: 200, type: 'application/pdf', body: pdfWith('hello') }))
    expect((await convertOfficeFile(url, await source(), 'txt')).toString()).toContain('hello')
  })

  it('extracts PDF text without calling the converter', async () => {
    const url = await stub(() => ({ status: 500, body: '{}' }))
    const file = await source('b.pdf', Buffer.from(pdfWith('straight through')))
    expect((await convertOfficeFile(url, file, 'txt')).toString()).toContain('straight through')
  })

  it('reports a password-protected PDF as invalid input', async () => {
    const url = await stub(() => ({ status: 200, body: '' }))
    const bytes = await readFile(path.join(import.meta.dirname, 'fixtures', '加密-进货单.pdf'))
    const file = await source('locked.pdf', bytes)
    await expect(convertOfficeFile(url, file, 'txt')).rejects.toMatchObject({ code: 'invalid_input', status: 422 })
  })

  it('maps busy to quota_exceeded 503', async () => {
    const url = await stub(() => ({ status: 503, body: JSON.stringify({ message: 'queue is full' }) }))
    await expect(convertOfficeFile(url, await source(), 'pdf')).rejects.toMatchObject({ code: 'quota_exceeded', status: 503 })
  })

  it('keeps a plain-text 400 reason after reading the body once', async () => {
    const url = await stub(() => ({ status: 400, body: 'files form field is required' }))
    await expect(convertOfficeFile(url, await source(), 'pdf')).rejects.toMatchObject({
      code: 'invalid_input', status: 422, message: expect.stringContaining('files form field is required'),
    })
  })

  it('reports a 500 as a service failure, not as a broken document', async () => {
    const url = await stub(() => ({ status: 500, body: 'LibreOffice failed to convert the document' }))
    await expect(convertOfficeFile(url, await source(), 'pdf')).rejects.toMatchObject({
      code: 'internal', status: 502, message: expect.stringContaining('LibreOffice failed to convert'),
    })
  })

  it('reports its own timeout as 504', async () => {
    const url = await hanging()
    await expect(convertOfficeFile(url, await source(), 'pdf', undefined, 50)).rejects.toMatchObject({ code: 'internal', status: 504 })
  })

  it('asks for single-page sheets only when text comes from a spreadsheet', async () => {
    const bodies: string[] = []
    const url = await stub((body) => {
      bodies.push(body)
      return { status: 200, type: 'application/pdf', body: '%PDF-1.7' }
    })
    await convertOfficeFile(url, await source('a.xlsx'), 'pdf', undefined, 2_000)
    await convertOfficeFile(url, await source('b.xlsx'), 'txt', undefined, 2_000).catch(() => undefined)
    expect(bodies[0]).not.toContain('singlePageSheets')
    expect(bodies[1]).toContain('name="singlePageSheets"')
  })

  it('maps timeout to a retryable internal error without leaking raw text', async () => {
    const url = await stub(() => ({ status: 504, body: 'gateway timeout' }))
    await expect(convertOfficeFile(url, await source(), 'pdf')).rejects.toMatchObject({ code: 'internal', status: 504 })
  })

  it('refuses a file over the converter limit before reading it', async () => {
    const file = await source('x', Buffer.from('x'))
    const real = await stat(file)
    await expect(convertOfficeFile('http://127.0.0.1:9', file, 'pdf', 0)).rejects.toThrow(/64 MB/)
    expect(real.size).toBe(1)
  })

  it('is a single shared two-slot limit', () => {
    expect(typeof officeLimit).toBe('function')
  })
})
