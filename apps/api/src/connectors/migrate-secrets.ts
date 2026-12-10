import type { DatabaseSync } from 'node:sqlite'

import type { ConnectorCrypto } from './crypto.js'

function replace(text: string, values: Record<string, string>): { text: string; keys: string[] } {
  const keys: string[] = []
  let out = text
  for (const [key, value] of Object.entries(values)) {
    if (value.trim().length < 6 || !out.includes(value)) continue
    out = out.split(value).join(`\${${key}}`)
    keys.push(key)
  }
  return { text: out, keys }
}

/**
 * Old rows stored expanded secrets in ref/env/headers. Restore only values that
 * still exist in connector_secrets; replace by whole value so ordinary config
 * stays untouched. Runs after the crypto key is loaded and is idempotent.
 */
export function migrateConnectorSecrets(db: DatabaseSync, crypto: ConnectorCrypto): void {
  const cols = db.prepare('PRAGMA table_info(connectors)').all() as unknown as { name: string }[]
  if (!cols.some((column) => column.name === 'secret_keys_json')) return
  db.exec('BEGIN')
  try {
    const rows = db.prepare('SELECT id, ref, env_json, headers_json, secret_keys_json FROM connectors').all() as unknown as { id: string; ref: string; env_json: string; headers_json: string; secret_keys_json: string }[]
    for (const row of rows) {
      const secret = db.prepare('SELECT * FROM connector_secrets WHERE connector_id = ?').get(row.id) as Parameters<ConnectorCrypto['open']>[0] | undefined
      if (!secret) continue
      let values: Record<string, string> = {}
      try {
        values = (JSON.parse(crypto.open(secret)) as { values?: Record<string, string> }).values ?? {}
      } catch {
        continue
      }
      const ref = replace(String(row.ref ?? ''), values)
      const env = replace(String(row.env_json ?? '{}'), values)
      const headers = replace(String(row.headers_json ?? '{}'), values)
      const keys = [...new Set([...(JSON.parse(String(row.secret_keys_json ?? '[]')) as string[]), ...ref.keys, ...env.keys, ...headers.keys])]
      if (keys.length === 0) continue
      db.prepare('UPDATE connectors SET ref = ?, env_json = ?, headers_json = ?, secret_keys_json = ? WHERE id = ?')
        .run(ref.text, env.text, headers.text, JSON.stringify(keys), row.id)
    }
    const oauth = db.prepare('SELECT connector_id, data FROM connector_oauth').all() as unknown as { connector_id: string; data: string }[]
    for (const row of oauth) {
      let sealed: { iv: string; tag: string; ciphertext: string; hint: string }
      try {
        sealed = JSON.parse(row.data) as typeof sealed
      } catch {
        continue
      }
      const data = JSON.parse(crypto.open(sealed)) as Record<string, unknown>
      const picked = Object.fromEntries(['clientInformation', 'tokens', 'codeVerifier', 'discoveryState'].filter((key) => key in data).map((key) => [key, data[key]]))
      const next = crypto.seal(JSON.stringify(picked), '')
      db.prepare('UPDATE connector_oauth SET data = ? WHERE connector_id = ?').run(JSON.stringify(next), row.connector_id)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
