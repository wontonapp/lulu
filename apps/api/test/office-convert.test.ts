import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFile, mkdtemp, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { OFFICE_MAX_BYTES, convertOfficeFile } from '../src/office-client.js'

const IMAGE_FILE = path.join(import.meta.dirname, '../../../deploy/gotenberg/image')
const FIXTURES = path.join(import.meta.dirname, 'fixtures')
const run = promisify(execFile)

let container: string | undefined
let url = ''
let network = ''
let gateway = ''
let officeIp = ''
const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gotenberg-'))
  dirs.push(dir)
  return dir
}

async function copy(name: string): Promise<string> {
  const file = path.join(await tempDir(), name)
  await copyFile(path.join(FIXTURES, name), file)
  return file
}

function freeThird(): number {
  const subnets = execFileSync('docker', ['network', 'ls', '-q'], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter((id) => id !== '')
    .map((id) => execFileSync('docker', ['network', 'inspect', '-f', '{{range .IPAM.Config}}{{.Subnet}} {{end}}', id], { encoding: 'utf8' }))
    .join(' ')
  for (let third = 50; third < 200; third += 1) if (!subnets.includes(`10.203.${third}.0/24`)) return third
  throw new Error('no free 10.203.x subnet for the test bridge')
}

async function freePort(): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>()
  const server = net.createServer()
  server.on('error', reject)
  server.listen(0, '0.0.0.0', () => {
    const address = server.address()
    if (!address || typeof address === 'string') return reject(new Error('no free port'))
    server.close(() => resolve(address.port))
  })
  return promise
}

beforeAll(async () => {
  const image = (await readFile(IMAGE_FILE, 'utf8')).trim()
  try {
    execFileSync('docker', ['image', 'inspect', image], { stdio: 'ignore' })
  } catch {
    try {
      execFileSync('docker', ['pull', image], { stdio: 'ignore', timeout: 240_000 })
    } catch {
      console.warn('gotenberg tests skipped: image missing and pull failed')
      return
    }
  }
  // Same shape as up.sh: alone on an internal bridge, no published ports.
  const third = freeThird()
  network = `office-test-${process.pid}`
  gateway = `10.203.${third}.1`
  officeIp = `10.203.${third}.2`
  execFileSync('docker', ['network', 'create', '--internal', '--subnet', `10.203.${third}.0/24`, '--gateway', gateway, network], { stdio: 'ignore' })
  container = `gotenberg-test-${process.pid}`
  execFileSync('docker', [
    'run', '-d', '--rm', '--name', container, '--network', network, '--ip', officeIp,
    '--pids-limit', '256', '--cpus', '2',
    '-e', 'API_TIMEOUT=120s', '-e', 'API_BODY_LIMIT=70MB', '-e', 'API_DISABLE_DOWNLOAD_FROM=true',
    '-e', 'CHROMIUM_DISABLE_ROUTES=true', '-e', 'LIBREOFFICE_AUTO_START=true', image,
  ], { stdio: 'ignore' })
  url = `http://${officeIp}:3000`
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    if (await fetch(`${url}/health`).then((response) => response.ok, () => false)) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('gotenberg did not become healthy')
}, 300_000)

afterAll(async () => {
  if (container) execFileSync('docker', ['rm', '-f', container], { stdio: 'ignore' })
  for (let attempt = 0; network && attempt < 5; attempt += 1) {
    try {
      execFileSync('docker', ['network', 'rm', network], { stdio: 'ignore' })
      break
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('office conversion through Gotenberg', () => {
  it('sits on an internal bridge with caps, no ports and no Chromium routes', () => {
    if (!container) return
    const inspected = JSON.parse(execFileSync('docker', ['inspect', container], { encoding: 'utf8' })) as {
      HostConfig: { PidsLimit: number; NanoCpus: number }
      NetworkSettings: { Ports: Record<string, unknown>; Networks: Record<string, unknown> }
      Config: { Env: string[] }
    }[]
    const info = inspected[0]!
    expect(info.NetworkSettings.Networks[network]).toBeTruthy()
    expect(Object.values(info.NetworkSettings.Ports).every((binding) => binding === null)).toBe(true)
    expect(info.HostConfig.PidsLimit).toBe(256)
    expect(info.HostConfig.NanoCpus).toBe(2_000_000_000)
    expect(info.Config.Env).toContain('CHROMIUM_DISABLE_ROUTES=true')
  })

  it('reaches the host bridge but not the internet', async () => {
    if (!container) return
    const { createServer } = await import('node:http')
    const probe = createServer((_request, response) => response.end('host-side'))
    await new Promise<void>((resolve) => probe.listen(0, '0.0.0.0', resolve))
    const port = (probe.address() as { port: number }).port
    try {
      // Async: the probe server runs on this same event loop.
      const reached = await run('docker', ['exec', container, 'curl', '-m', '2', '-sf', `http://${gateway}:${port}/`], { encoding: 'utf8' })
      expect(reached.stdout).toBe('host-side')
      await expect(run('docker', ['exec', container, 'curl', '-m', '2', '-sf', 'http://1.1.1.1'], { encoding: 'utf8' })).rejects.toThrow()
    } finally {
      await new Promise<void>((resolve) => probe.close(() => resolve()))
    }
  })
  it('renders a real spreadsheet as a PDF', async () => {
    if (!url) return
    const pdf = await convertOfficeFile(url, await copy('office.xlsx'), 'pdf')
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  }, 120_000)

  it('extracts cell text for file_read', async () => {
    if (!url) return
    const text = await convertOfficeFile(url, await copy('office.xlsx'), 'txt')
    expect(text.toString('utf8')).toContain('云雀')
  }, 120_000)

  it('still returns a PDF for bytes that only look like a docx', async () => {
    if (!url) return
    const file = path.join(await tempDir(), 'broken.docx')
    await writeFile(file, 'not really a docx')
    const pdf = await convertOfficeFile(url, file, 'pdf')
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  }, 120_000)

  it('reports the LibreOffice reason for an encrypted PDF, and decrypts text directly', async () => {
    if (!url) return
    const file = await copy('加密-进货单.pdf')
    const failure = await convertOfficeFile(url, file, 'pdf').catch((error: Error) => error)
    expect(failure).toMatchObject({ code: 'internal', status: 502 })
    expect((failure as Error).message).toContain('LibreOffice failed')
    await expect(convertOfficeFile(url, file, 'txt')).rejects.toMatchObject({ code: 'invalid_input', status: 422 })
  }, 120_000)

  it('accepts a full 64 MB file', async () => {
    if (!url) return
    const file = await copy('扫描件-进货单.pdf')
    await truncate(file, OFFICE_MAX_BYTES)
    const pdf = await convertOfficeFile(url, file, 'pdf')
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  }, 120_000)

  it('follows a symlink to a file outside the task directory', async () => {
    if (!url) return
    const link = path.join(await tempDir(), 'link.xlsx')
    await symlink(path.join(FIXTURES, 'office.xlsx'), link)
    const pdf = await convertOfficeFile(url, link, 'pdf')
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  }, 120_000)
})
