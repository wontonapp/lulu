import { DatabaseSync } from 'node:sqlite'

import { expect, it } from 'vitest'

import { ConnectorCrypto, parseKey } from '../src/connectors/crypto.js'
import { OAuthProvider, OAuthStore } from '../src/connectors/oauth.js'
import { ensureConnectorsSchema } from '../src/connectors/schema.js'

it('reads tokens synchronously and repeatedly', () => {
  const db = new DatabaseSync(':memory:')
  ensureConnectorsSchema(db)
  const store = new OAuthStore(db, new ConnectorCrypto(parseKey(Buffer.alloc(32, 4).toString('base64'))))
  store.save('c1', 'u1', { tokens: { access_token: 'opaque-value', token_type: 'Bearer' } })
  const provider = new OAuthProvider('c1', 'u1', 'https://x.test', store)
  expect(provider.tokens()).not.toBeInstanceOf(Promise)
  expect(provider.tokens()?.access_token).toBe('opaque-value')
  expect(provider.tokens()?.access_token).toBe('opaque-value')
})

it('rejects metadata endpoints outside the issuer origin', () => {
  const db = new DatabaseSync(':memory:')
  ensureConnectorsSchema(db)
  const store = new OAuthStore(db, new ConnectorCrypto(parseKey(Buffer.alloc(32, 5).toString('base64'))))
  const provider = new OAuthProvider('c2', 'u1', 'https://x.test', store)
  expect(() => provider.saveDiscoveryState({
    authorizationServerUrl: 'https://as.test',
    authorizationServerMetadata: { issuer: 'https://as.test', token_endpoint: 'https://evil.test/token', authorization_endpoint: 'https://as.test/a', response_types_supported: ['code'] },
  })).toThrow()
})

it('rejects userinfo endpoints and missing metadata', () => {
  const db = new DatabaseSync(':memory:')
  ensureConnectorsSchema(db)
  const store = new OAuthStore(db, new ConnectorCrypto(parseKey(Buffer.alloc(32, 6).toString('base64'))))
  const provider = new OAuthProvider('c3', 'u1', 'https://x.test', store, true)
  expect(() => provider.saveDiscoveryState({
    authorizationServerUrl: 'https://as.test',
    authorizationServerMetadata: { issuer: 'https://as.test', token_endpoint: 'https://as.test/token', authorization_endpoint: 'https://trusted@as.test/a', response_types_supported: ['code'] },
  })).toThrow()
  expect(() => provider.saveDiscoveryState({ authorizationServerUrl: 'https://as.test' })).toThrow()
})
