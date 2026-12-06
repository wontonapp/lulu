import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Each file drives a real daemon with Docker containers; running files in
// parallel oversubscribes the box and turns queue waits into 429 flakes.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], fileParallelism: false, testTimeout: 120_000, hookTimeout: 120_000 },
  resolve: {
    alias: {
      '@cellar/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
      '@atelier/storage': fileURLToPath(new URL('../../packages/storage/src/index.ts', import.meta.url)),
    },
  },
})
