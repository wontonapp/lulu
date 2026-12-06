import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@cellar/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
      '@atelier/storage': fileURLToPath(new URL('../../packages/storage/src/index.ts', import.meta.url)),
      '@web/routes': fileURLToPath(new URL('../web/src/routes.ts', import.meta.url)),
    },
  },
  server: {
    watch: { ignored: ['**/data/**', '**/backups/**', '**/e2e/shots/**'] },
  },
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: [fileURLToPath(new URL('../../vitest.setup.ts', import.meta.url))],
    globalSetup: ['test/global-setup.ts'],
    environment: 'node',
    // Shared host: parallel merges and CI can stretch a mint case past a minute.
    testTimeout: 120_000,
    hookTimeout: 90_000,
    // Shared host: a worker per core makes SQLite/tmpfs contention flaky.
    maxWorkers: 4,
    // Threads share the main 4 GB heap and OOM with the whole suite; forks keep it per worker.
    pool: 'forks',
    // Host shells run with NODE_ENV=production; tests behave like a dev box.
    // Public mode keeps the historical expectations; local mode is explicit.
    env: { NODE_ENV: 'test', PUBLIC_ENABLED: '1' },
  },
})
