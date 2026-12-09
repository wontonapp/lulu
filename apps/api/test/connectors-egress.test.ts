import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { ConnectorEgress, normalizeDomains } from '../src/connectors/egress.js'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function setup(): Promise<{ egress: ConnectorEgress; dir: string; reloads: () => number }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'acl-'))
  dirs.push(dir)
  let count = 0
  const egress = new ConnectorEgress(dir, async () => {
    count += 1
  })
  return { egress, dir, reloads: () => count }
}

describe('connector egress ACLs', () => {
  it('lowercases, strips scheme/path and de-duplicates', () => {
    expect(normalizeDomains(['HTTPS://Open.Feishu.CN/api:443', 'open.feishu.cn', '192.0.2.4'])).toEqual(['192.0.2.4', 'open.feishu.cn'])
  })

  it('writes one file per live container and removes it on the last release', async () => {
    const { egress, dir, reloads } = await setup()
    await egress.hold('172.30.0.5', 'u1', ['a.example', 'b.example'])
    await egress.hold('172.30.0.5', 'u1', ['a.example', 'b.example'])
    const files = await readdir(dir)
    expect(files).toEqual(['ip-172.30.0.5.conf'])
    const text = await readFile(path.join(dir, files[0] as string), 'utf8')
    expect(text).toContain('acl mcp_src_172_30_0_5 src 172.30.0.5')
    expect(text).toContain('.a.example')
    expect(text).toContain('http_access allow mcp_port mcp_src_172_30_0_5 mcp_dst_172_30_0_5')
    expect(reloads()).toBe(2)

    await egress.release('172.30.0.5')
    expect(await readdir(dir)).toEqual(['ip-172.30.0.5.conf'])
    await egress.release('172.30.0.5')
    expect(await readdir(dir)).toEqual([])
  })

  it('rewrites every file of the user when domains change', async () => {
    const { egress, dir } = await setup()
    await egress.hold('172.30.0.6', 'u1', ['old.example'])
    await egress.update('u1', ['new.example'])
    const text = await readFile(path.join(dir, 'ip-172.30.0.6.conf'), 'utf8')
    expect(text).toContain('new.example')
    expect(text).not.toContain('old.example')
  })
})

it('writes no allow line for an empty list and isolates two connectors of one user', async () => {
  const { egress, dir } = await setup()
  await egress.hold('172.30.0.7', 'u1', [], 'c1')
  expect(await readFile(path.join(dir, 'ip-172.30.0.7.conf'), 'utf8')).not.toContain('http_access allow')
  await egress.hold('172.30.0.8', 'u1', ['b.example'], 'c2')
  await egress.update('u1', ['new.example'], 'c2')
  expect(await readFile(path.join(dir, 'ip-172.30.0.7.conf'), 'utf8')).not.toContain('new.example')
  expect(await readFile(path.join(dir, 'ip-172.30.0.8.conf'), 'utf8')).toContain('new.example')
})

it('ties an IP-only connector to its literal instead of allowing everything', async () => {
  const { egress, dir } = await setup()
  await egress.hold('172.30.0.9', 'u1', ['1.1.1.1'])
  const ipv4 = await readFile(path.join(dir, 'ip-172.30.0.9.conf'), 'utf8')
  expect(ipv4).toContain('acl mcp_dst_172_30_0_9_ip dst 1.1.1.1')
  expect(ipv4).toContain('http_access allow mcp_port mcp_src_172_30_0_9 mcp_dst_172_30_0_9_ip')
  expect(ipv4).not.toMatch(/^http_access allow mcp_port mcp_src_172_30_0_9$/m)

  await egress.hold('172.30.0.10', 'u1', ['[2001:4860:4860::8888]'])
  const ipv6 = await readFile(path.join(dir, 'ip-172.30.0.10.conf'), 'utf8')
  expect(ipv6).toContain('acl mcp_dst_172_30_0_10_ip dst 2001:4860:4860::8888')
  expect(ipv6).not.toContain('[')
  expect(ipv6).not.toMatch(/^http_access allow mcp_port mcp_src_172_30_0_10$/m)
})
