import os from 'node:os'
import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

/** The box is shared with a dozen other sessions; half their load is CPU-wait. */
const spare = Math.round(os.availableParallelism() - os.loadavg()[0]! / 2)
const maxWorkers = Number(process.env.MINT_TEST_WORKERS ?? Math.min(6, Math.max(4, spare)))

export default defineConfig({
  cacheDir: fileURLToPath(new URL('../../.cache/vitest/api', import.meta.url)),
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
    fsModuleCachePath: fileURLToPath(new URL('../../.cache/vitest/api/modules', import.meta.url)),
    include: ['test/**/*.test.ts'],
    setupFiles: [fileURLToPath(new URL('../../vitest.setup.ts', import.meta.url))],
    globalSetup: ['test/global-setup.ts'],
    environment: 'node',
    // Shared host: parallel merges and CI can stretch a mint case past a minute.
    testTimeout: 120_000,
    hookTimeout: 90_000,
    // Shared host: a worker per core makes SQLite/tmpfs contention flaky.
    maxWorkers,
    // Threads share the main 4 GB heap and OOM with the whole suite; forks keep it per worker.
    pool: 'forks',
    // Host shells run with NODE_ENV=production; tests behave like a dev box.
    // Public mode keeps the historical expectations; local mode is explicit.
    env: { NODE_ENV: 'test', PUBLIC_ENABLED: '1' },
  },
})
