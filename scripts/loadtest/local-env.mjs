// Reads deploy/local.env for the load-test scripts (Node has no `source`).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const repoRoot = path.resolve(import.meta.dirname, '../..')

export function expandHome(value) {
  if (value === '~') return os.homedir()
  return value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value
}

export function localConfig() {
  const file = process.env.ATELIER_LOCAL_ENV ?? path.join(repoRoot, 'deploy/local.env')
  if (!fs.existsSync(file)) {
    throw new Error(`missing ${file}; copy deploy/local.env.example and fill it`)
  }
  const values = {}
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) continue
    let value = line.slice(eq + 1).trim()
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1)
    const key = line.slice(0, eq).trim()
    values[key] = value.replace(/\$(\w+)|\$\{(\w+)\}/g, (_, a, b) => {
      const name = a ?? b
      return name === 'HOME' ? os.homedir() : values[name] ?? ''
    })
  }
  return values
}
