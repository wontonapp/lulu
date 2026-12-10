import { DatabaseSync } from 'node:sqlite'

import { expect, it } from 'vitest'

import { ConnectorCrypto, parseKey } from '../src/connectors/crypto.js'
import { migrateConnectorSecrets } from '../src/connectors/migrate-secrets.js'
import { ensureConnectorsSchema } from '../src/connectors/schema.js'

it('restores only stored secret values and strips nested OAuth rows', () => {
  const db = new DatabaseSync(':memory:')
  ensureConnectorsSchema(db)
  const crypto = new ConnectorCrypto(parseKey(Buffer.alloc(32, 3).toString('base64')))
  const secret = crypto.seal(JSON.stringify({ values: { token: 'supersecret-123' } }), 'supersecret-123')
  db.prepare("INSERT INTO connectors (id,user_id,kind,source,name,ref,env_json,created_at,updated_at) VALUES ('c1','u','mcp_stdio','url','x','node x --token supersecret-123','{\"A\":\"supersecret-123\",\"secure\":\"1\"}',1,1)").run()
  db.prepare('INSERT INTO connector_secrets (connector_id,iv,tag,ciphertext,hint,updated_at) VALUES (?,?,?,?,?,1)').run(secret.iv ? 'c1' : 'c1', secret.iv, secret.tag, secret.ciphertext, secret.hint)
  const nested = crypto.seal(JSON.stringify({ tokens: { access_token: 'a' }, row: { data: 'old' } }), '')
  db.prepare("INSERT INTO connector_oauth (connector_id,user_id,data,updated_at) VALUES ('c1','u',?,1)").run(JSON.stringify(nested))

  migrateConnectorSecrets(db, crypto)
  migrateConnectorSecrets(db, crypto)
  const row = db.prepare("SELECT ref, env_json, secret_keys_json FROM connectors WHERE id='c1'").get() as Record<string, string>
  expect(row.ref).toBe('node x --token ${token}')
  expect(JSON.parse(row.env_json!)).toEqual({ A: '${token}', secure: '1' })
  expect(JSON.parse(row.secret_keys_json!)).toEqual(['token'])
  const oauth = db.prepare("SELECT data FROM connector_oauth WHERE connector_id='c1'").get() as { data: string }
  const plain = JSON.parse(crypto.open(JSON.parse(oauth.data))) as Record<string, unknown>
  expect(plain.tokens).toEqual({ access_token: 'a' })
  expect(plain.row).toBeUndefined()
})
