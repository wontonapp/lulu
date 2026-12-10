import { createServer } from 'node:net'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildApp } from '../src/app.js'

// No fetch-target mock here: this walks the production resolution path, where
// a loopback mail host must be refused before anything is dialled.
describe('email connector against private addresses', () => {
  it('refuses imapHost=127.0.0.1 without connecting or showing its banner', async () => {
    let connections = 0
    const server = createServer((socket) => {
      connections += 1
      socket.write('* OK PRIVATE-BANNER-v1\r\n')
      socket.on('data', () => socket.write('A1 OK anything\r\n'))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-mail-private-'))
    const passwordFile = path.join(dir, 'admin-password')
    await writeFile(passwordFile, 'admin-password-1')
    const built = await buildApp({
      config: {
        dataDir: path.join(dir, 'data'),
        storageRoot: path.join(dir, 'storage'),
        artifactsDir: path.join(dir, 'artifacts'),
        dbPath: path.join(dir, 'test.db'),
        sessionSecret: 'test-session-secret',
        previewSecret: 'test-preview-secret',
        apiKey: 'test-ops-key',
        adminPasswordFile: passwordFile,
        modelApiKey: 'test',
        execUrl: 'http://127.0.0.1:1',
      },
      logger: false,
    })
    try {
      await built.app.ready()
      const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
      const cookie = String(login.headers['set-cookie']).split(';')[0] ?? ''
      const preview = await built.app.inject({
        method: 'POST',
        url: '/api/connectors/preview',
        headers: { cookie },
        payload: {
          catalogId: 'email',
          fields: {
            email: 'owner@example.test',
            authCode: 'authcode-1234',
            imapHost: '127.0.0.1',
            imapPort: String(port),
            smtpHost: '127.0.0.1',
            smtpPort: '25',
            secure: '0',
          },
        },
      })
      const body = preview.json() as { error: { category: string; message: string } }
      expect(preview.statusCode, preview.body).toBe(422)
      expect(body.error.category).toBe('egress_blocked')
      expect(body.error.message).toContain('内网')
      expect(body.error.message).not.toContain('PRIVATE-BANNER')
      expect(connections).toBe(0)
    } finally {
      await built.app.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)
})
