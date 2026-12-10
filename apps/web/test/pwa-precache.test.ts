import { describe, expect, it } from 'vitest'

import { precacheShell } from '../src/pwa-precache'

const html = `<!doctype html><html><head>
<script type="module" crossorigin src="/assets/index-a1.js"></script>
<link rel="modulepreload" crossorigin href="/assets/react-b2.js">
<link rel="modulepreload" crossorigin href="/assets/shared~pets-layout~project-page~dm-p~ej8wx6l4-h0vAp_I_.js">
<link rel="stylesheet" crossorigin href="/assets/index-c3.css">
<link rel="manifest" href="/manifest.webmanifest">
</head><body><div id="root"></div></body></html>`

const urls = (list: string[]) => precacheShell(list.map((url) => ({ url, revision: null })), () => html).map((entry) => entry.url)

describe('service worker precache', () => {
  it('keeps every block index.html loads, whatever the bundler named it', () => {
    const kept = urls([
      'index.html',
      'assets/index-a1.js',
      'assets/react-b2.js',
      'assets/shared~pets-layout~project-page~dm-p~ej8wx6l4-h0vAp_I_.js',
      'assets/index-c3.css',
    ])
    expect(kept).toHaveLength(5)
  })

  it('leaves route chunks to load on demand', () => {
    const kept = urls(['assets/index-a1.js', 'assets/pets-page-d4.js', 'assets/pets-page-e5.css', 'assets/shared-unused-f6.js'])
    expect(kept).toEqual(['assets/index-a1.js'])
  })

  it('keeps the non-script shell files', () => {
    const kept = urls(['index.html', 'icon.svg', 'brand/mark.png', 'assets/pets-page-d4.js'])
    expect(kept).toEqual(['index.html', 'icon.svg', 'brand/mark.png'])
  })

  it('does not need a built index.html when nothing built is listed', () => {
    const entries = [{ url: 'index.html' }, { url: 'workbox-1.js' }]
    expect(precacheShell(entries, () => { throw new Error('no dist') })).toEqual(entries)
  })
})
