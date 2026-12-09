import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  cacheDir: fileURLToPath(new URL('../../.cache/vitest/web', import.meta.url)),
  define: { __PUBLIC_ENABLED__: JSON.stringify(process.env.PUBLIC_ENABLED !== '0') },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@cellar/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
      'capsule-club-ui/engine': fileURLToPath(new URL('./vendor/capsule-club-ui/engine/cc-engine.js', import.meta.url)),
      'virtual:pwa-register': fileURLToPath(new URL('./test/stubs/pwa-register.ts', import.meta.url)),
    },
  },
  server: {
    watch: { ignored: ['**/data/**', '**/backups/**', '**/e2e/shots/**'] },
  },
  test: {
    fsModuleCachePath: fileURLToPath(new URL('../../.cache/vitest/web/modules', import.meta.url)),
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx', 'src/**/*.test.ts', 'src/**/*.test.tsx'],
    setupFiles: [fileURLToPath(new URL('../../vitest.setup.ts', import.meta.url))],
    environment: 'node',
    // The gate runs this beside the api suite on a shared box; 5 s is tight there.
    testTimeout: 15_000,
    hookTimeout: 15_000,
    teardownTimeout: 20_000,
    // The host shell runs with NODE_ENV=production; without this React loads
    // its production build and react-dom/test-utils finds no React.act.
    env: { NODE_ENV: 'test' },
  },
})
