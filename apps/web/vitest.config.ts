import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  define: { __PUBLIC_ENABLED__: JSON.stringify(process.env.PUBLIC_ENABLED !== '0') },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@cellar/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
      'virtual:pwa-register': fileURLToPath(new URL('./test/stubs/pwa-register.ts', import.meta.url)),
    },
  },
  server: {
    watch: { ignored: ['**/data/**', '**/backups/**', '**/e2e/shots/**'] },
  },
  test: {
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    setupFiles: [fileURLToPath(new URL('../../vitest.setup.ts', import.meta.url))],
    environment: 'node',
    // The host shell runs with NODE_ENV=production; without this React loads
    // its production build and react-dom/test-utils finds no React.act.
    env: { NODE_ENV: 'test' },
  },
})
