// The shell must revalidate on every load; hashed assets may cache forever.
// Usage: node e2e/sw-headers.mjs http://127.0.0.1:3020
const base = process.argv[2]
if (!base) throw new Error('用法：node e2e/sw-headers.mjs <入口地址>')
const home = await fetch(new URL('/', base))
const html = await home.text()
const asset = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1]
if (!asset) throw new Error('首页没有入口脚本')
for (const path of ['/', '/index.html', '/sw.js', '/manifest.webmanifest']) {
  const response = await fetch(new URL(path, base))
  const cache = response.headers.get('cache-control') ?? ''
  if (!response.ok || !/\bno-cache\b/.test(cache)) throw new Error(`${path}: ${response.status} ${cache}`)
  console.log(`${path} ${response.status} ${cache}`)
}
const response = await fetch(new URL(asset, base))
const cache = response.headers.get('cache-control') ?? ''
if (!response.ok || !/\bimmutable\b/.test(cache)) throw new Error(`${asset}: ${response.status} ${cache}`)
console.log(`${asset} ${response.status} ${cache}`)
