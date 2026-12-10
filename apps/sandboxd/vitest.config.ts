import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Each file drives a real daemon with Docker containers. Two files at once was
// slower than serial on the shared box (queue waits turn into 429s), so one.
// SANDBOX_TEST_WORKERS raises it for a dedicated machine.
export default defineConfig({
  cacheDir: fileURLToPath(new URL('../../.cache/vitest/sandboxd', import.meta.url)),
  test: {
    fsModuleCachePath: fileURLToPath(new URL('../../.cache/vitest/sandboxd/modules', import.meta.url)),
    include: ['test/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
  resolve: {
    alias: {
      '@cellar/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
      '@atelier/storage': fileURLToPath(new URL('../../packages/storage/src/index.ts', import.meta.url)),
    },
  },
})
