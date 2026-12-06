import { fileURLToPath, URL } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

import { NAVIGATE_FALLBACK_DENYLIST } from './src/pwa-paths'

// Dev proxy target: A1's dev API. Override with ATELIER_API=http://host:port.
const apiTarget = process.env.ATELIER_API ?? 'http://127.0.0.1:3021'
// up.sh exports PUBLIC_ENABLED; unset counts as public so dev matches the full list.
const publicEnabled = process.env.PUBLIC_ENABLED !== '0'
// up.sh renders the deployment list and exports it; builds for a real box
// must not bake in the committed example names.
const previewSources = process.env.PREVIEW_ORIGINS_FILE

export default defineConfig({
  define: { __PUBLIC_ENABLED__: JSON.stringify(publicEnabled) },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: '噜噜',
        short_name: '噜噜',
        description: '内网 Agent 工作台',
        lang: 'zh-CN',
        theme_color: '#f4f1ea',
        background_color: '#f4f1ea',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: '/icon-192.webp', sizes: '192x192', type: 'image/webp' },
          { src: '/icon-512.webp', sizes: '512x512', type: 'image/webp' },
          { src: '/icon-maskable-512.webp', sizes: '512x512', type: 'image/webp', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Only the shell is precached. Route chunks load on demand and are cached
        // after first use instead of every phone downloading admin/xterm upfront.
        // Only the shell and its two install icons: the rest is fetch-on-use.
        globPatterns: ['index.html', 'assets/index-*.{js,css}', 'assets/icons-*.js', 'icon.svg', 'icon-192.webp', 'icon-maskable-512.webp'],
        globIgnores: ['**/admin-page-*.js'],
        importScripts: ['push-sw.js'],
        cleanupOutdatedCaches: true,
        navigateFallback: '/index.html',
        // Edge 302s preview links to their own hosts; the SW must not answer them.
        navigateFallbackDenylist: NAVIGATE_FALLBACK_DENYLIST,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/assets/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'atelier-assets',
              expiration: { maxEntries: 80, maxAgeSeconds: 30 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
      devOptions: { enabled: true },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@cellar/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
      ...(previewSources ? { '../../../../deploy/preview-sources.json': previewSources } : {}),
    },
  },
  server: {
    port: 3029,
    allowedHosts: ['atelier.local'],
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false, ws: true },
      '/healthz': { target: apiTarget, changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: {
        // One icon module for the whole shell instead of a request per glyph.
        manualChunks: (id) => (id.includes('kubai-icons-react') ? 'icons' : undefined),
      },
    },
  },
})
