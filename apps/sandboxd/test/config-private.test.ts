import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it } from 'vitest'

import { loadConfig } from '../src/config.js'

function privateV4(cidr: string): boolean {
  const [a, b] = cidr.split('.').map(Number)
  return a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168)
}

// Docker's default allocator walks 172.17-31/16 and 192.168/16; a bridge in
// those ranges collides when the pool reaches the same /20.
function dockerDefault(cidr: string): boolean {
  const [a, b] = cidr.split('.').map(Number)
  return (a === 172 && b! >= 17 && b! <= 31) || (a === 192 && b === 168)
}

it('keeps both sandbox and connector bridges inside RFC1918', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sandboxd-key-'))
  const key = path.join(dir, 'key')
  writeFileSync(key, 'sandboxd-test-key-long')
  process.env.SANDBOXD_KEY_FILE = key
  const config = loadConfig()
  expect(privateV4(config.networkSubnet)).toBe(true)
  expect(privateV4(config.connectorSubnet)).toBe(true)
  expect(dockerDefault(config.connectorSubnet)).toBe(false)
})

it('refuses a key file that is empty or too short', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sandboxd-key-'))
  const key = path.join(dir, 'key')
  process.env.SANDBOXD_KEY_FILE = key
  for (const content of ['', '   \n', 'short']) {
    writeFileSync(key, content)
    expect(() => loadConfig()).toThrow(/key/i)
  }
})
