import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

import { NAVIGATE_FALLBACK_DENYLIST } from './src/pwa-paths'
import { precacheShell } from './src/pwa-precache'

// Dev proxy target: A1's dev API. Override with ATELIER_API=http://host:port.
const apiTarget = process.env.ATELIER_API ?? 'http://127.0.0.1:3021'
// up.sh exports PUBLIC_ENABLED; unset counts as public so dev matches the full list.
const publicEnabled = process.env.PUBLIC_ENABLED !== '0'
const autoUser = process.env.ATELIER_AUTO_USER
const autoPass = process.env.ATELIER_AUTO_PASS
// up.sh renders the deployment list and exports it; builds for a real box
// must not bake in the committed example names.
const previewSources = process.env.PREVIEW_ORIGINS_FILE
// The service worker is generated after the build writes this file.
const builtIndex = fileURLToPath(new URL('./dist/index.html', import.meta.url))

/**
 * Temporary instances can open straight into the demo account: the first HTML
 * visit logs in through the dev proxy and redirects back with the session
 * cookie. Builds and ordinary dev servers are untouched.
 */
function autoLogin(): Plugin | null {
  if (!autoUser || !autoPass) return null
  return {
    name: 'atelier-auto-login',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.method !== 'GET' || !String(req.headers.accept ?? '').includes('text/html') || req.url?.startsWith('/api/')) return next()
        if (/atelier\.session_token=|atelier_sid=/.test(req.headers.cookie ?? '')) return next()
        if (req.url?.includes('_login=1')) return next()
        const response = await fetch(`${apiTarget}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: autoUser, password: autoPass }),
        }).catch((error: unknown) => {
          server.config.logger.warn(`auto-login 失败：${String(error)}`)
          return null
        })
        if (!response?.ok) {
          if (response) server.config.logger.warn(`auto-login ${response.status}`)
          return next()
        }
        const url = new URL(req.url ?? '/', 'http://localhost')
        url.searchParams.set('_login', '1')
        res.writeHead(302, { location: `${url.pathname}${url.search}`, 'set-cookie': response.headers.getSetCookie() })
        res.end()
      })
    },
  }
}
export default defineConfig({
  define: { __PUBLIC_ENABLED__: JSON.stringify(publicEnabled), __BUILD_SHA__: JSON.stringify(process.env.BUILD_SHA ?? process.env.ATELIER_BUILD_SHA ?? 'dev') },
  plugins: [
    react(),
    tailwindcss(),
    ...(autoLogin() ? [autoLogin() as Plugin] : []),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: '噜噜',
        short_name: '噜噜',
        description: '噜噜 · 自己的 AI 伙伴',
        lang: 'zh-CN',
        theme_color: '#ffffff',
        background_color: '#ffffff',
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
        // Only the shell is precached; route chunks load on demand. The shell is
        // whatever the built index.html loads, so renamed chunks stay covered;
        // budget.mjs checks it after the build.
        globPatterns: ['index.html', 'assets/*.{js,css}', 'brand/*.png', 'icon.svg', 'icon-192.webp', 'icon-maskable-512.webp'],
        manifestTransforms: [(entries) => ({ manifest: precacheShell(entries, () => readFileSync(builtIndex, 'utf8')), warnings: [] })],
        importScripts: ['push-sw.js'],
        clientsClaim: true,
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
              expiration: { maxEntries: 200, maxAgeSeconds: 30 * 24 * 60 * 60 },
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
      'capsule-club-ui/engine': fileURLToPath(new URL('./vendor/capsule-club-ui/engine/cc-engine.js', import.meta.url)),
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
        // Vendor blocks stay put when app code changes. react and its scheduler
        // share one group so no cycle can split them.
        codeSplitting: {
          // Keep small named groups instead of folding them into a neighbour.
          minSize: 1000,
          groups: [
            { name: 'react', priority: 100, test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ },
            { name: 'router', priority: 100, entriesAware: true, test: /node_modules[\\/]react-router/ },
            { name: 'query', priority: 100, test: /node_modules[\\/]@tanstack[\\/]/ },
            { name: 'radix-slot', priority: 100, test: /node_modules[\\/]@radix-ui[\\/]react-(?:primitive|slot|compose-refs)[\\/]/ },
            { name: 'radix-core', priority: 100, test: /node_modules[\\/]radix-ui[\\/]dist[\\/]tooltip\.|node_modules[\\/]@radix-ui[\\/]react-(?:tooltip|id|portal|presence|use-controllable-state|use-callback-ref|use-effect-event|use-layout-effect|use-previous|use-size|visually-hidden)[\\/]/ },
            { name: 'radix', priority: 100, entriesAware: true, test: /node_modules[\\/](?:radix-ui|@radix-ui)[\\/]/ },
            // Shared app helpers: routes and the entry both import them.
            { name: 'shared', priority: 100, entriesAware: true, test: /[\\/]src[\\/](?:lib|hooks)[\\/]|[\\/]packages[\\/]shared[\\/]/ },
            // Data hooks and the event stream are imported by the entry and by
            // every page; keep them out of the entry's edit-sensitive hash.
            { name: 'avatars', priority: 100, test: /[\\/]src[\\/]features[\\/][^/]+[\\/](?:avatar|group-avatar)\.tsx$/ },
            { name: 'shared-data', priority: 100, entriesAware: true, test: /[\\/]src[\\/]features[\\/][^/]+[\\/](?:data|queries|model|avatar|group-avatar)\.tsx?$|[\\/]src[\\/]features[\\/]events[\\/]/ },
            { name: 'shell', priority: 100, test: /[\\/]src[\\/]components[\\/](?:brand|mark|error-state|network-status|step-eyes|icons-core)\.tsx$/ },
            { name: 'ui-core', priority: 100, test: /[\\/]src[\\/]components[\\/]ui[\\/](?:button|spinner|sonner|tooltip)\.tsx$/ },
          ],
        },
      },
    },
  },
})
