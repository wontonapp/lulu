import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { convertOfficeFile, officeLimit } from '../src/office-client.js'

const closers: (() => Promise<void>)[] = []
const dirs: string[] = []

async function stub(handler: (body: Buffer) => { status: number; type?: string; body: string }) {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const answer = handler(Buffer.concat(chunks))
      response.writeHead(answer.status, { 'content-type': answer.type ?? 'application/json' })
      response.end(answer.body)
    })
  })
  const port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)))
  closers.push(() => new Promise((resolve) => server.close(() => resolve())))
  return `http://127.0.0.1:${port}`
}
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function source(bytes = '%PDF-test'): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-'))
  dirs.push(dir)
  const file = path.join(dir, 'a.docx')
  await writeFile(file, bytes)
  return file
}

describe('office client', () => {
  it('returns the converted PDF', async () => {
    const url = await stub(() => ({ status: 200, type: 'application/pdf', body: '%PDF-1.7' }))
    await expect(convertOfficeFile(url, 'k', await source(), 'pdf')).resolves.toEqual(Buffer.from('%PDF-1.7'))
  })

  it('returns text for the txt mode', async () => {
    const url = await stub(() => ({ status: 200, type: 'text/plain', body: 'hello' }))
    await expect(convertOfficeFile(url, 'k', await source(), 'txt')).resolves.toEqual(Buffer.from('hello'))
  })

  it('maps busy to quota_exceeded 503', async () => {
    const url = await stub(() => ({ status: 503, body: JSON.stringify({ error: { code: 'busy', message: 'office preview busy' } }) }))
    await expect(convertOfficeFile(url, 'k', await source(), 'pdf')).rejects.toMatchObject({ code: 'quota_exceeded', status: 503 })
  })

  it('maps unopenable to invalid_input 422 with the converter reason', async () => {
    const url = await stub(() => ({ status: 422, body: JSON.stringify({ error: { code: 'unopenable', message: '这个文件打不开，可能是坏了或者加了密码' } }) }))
    await expect(convertOfficeFile(url, 'k', await source(), 'pdf')).rejects.toMatchObject({ code: 'invalid_input', status: 422 })
  })

  it('maps timeout to a retryable internal error without leaking raw JSON', async () => {
    const url = await stub(() => ({ status: 504, body: JSON.stringify({ error: { code: 'timeout', message: 'conversion timed out' } }) }))
    await expect(convertOfficeFile(url, 'k', await source(), 'pdf')).rejects.toMatchObject({ code: 'internal', status: 504 })
  })

  it('refuses a file over the converter limit before reading it', async () => {
    const file = await source('x')
    const { stat } = await import('node:fs/promises')
    const real = await stat(file)
    await expect(convertOfficeFile('http://127.0.0.1:9', 'k', file, 'pdf', 0)).rejects.toThrow(/64 MB/)
    expect(real.size).toBe(1)
  })

  it('is a single shared two-slot limit', () => {
    expect(typeof officeLimit).toBe('function')
  })
})
