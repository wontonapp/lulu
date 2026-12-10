import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  cacheDir: fileURLToPath(new URL('../../.cache/vitest/storage', import.meta.url)),
  test: {
    fsModuleCachePath: fileURLToPath(new URL('../../.cache/vitest/storage/modules', import.meta.url)),
    include: ['test/**/*.test.ts'],
    environment: 'node',
    setupFiles: [fileURLToPath(new URL('../../vitest.setup.ts', import.meta.url))],
  },
})
