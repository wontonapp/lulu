// A real service-worker upgrade in a persistent WebKit profile: the idle page
// must switch builds, a draft must wait until it is cleared.
// Usage: npm run build -w @cellar/web && node e2e/sw-update.mjs
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { webkit } from 'playwright'

const dist = path.resolve('apps/web/dist')
const work = await mkdtemp(path.join(tmpdir(), 'atelier-sw-update-'))
const oldRoot = path.join(work, 'old')
const newRoot = path.join(work, 'new')
await cp(dist, oldRoot, { recursive: true })
await cp(dist, newRoot, { recursive: true })

async function retitle(root, title) {
  const file = path.join(root, 'index.html')
  const html = (await readFile(file, 'utf8')).replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
  await writeFile(file, html)
  const revision = createHash('md5').update(html).digest('hex')
  const swFile = path.join(root, 'sw.js')
  const before = await readFile(swFile, 'utf8')
  const sw = before.replace(/url:"index\.html",revision:"[^"]*"/, `url:"index.html",revision:"${revision}"`)
  if (sw === before) throw new Error('sw.js 没有 index.html revision')
  await writeFile(swFile, sw)
}
await retitle(oldRoot, 'OLD BUILD')
await retitle(newRoot, 'NEW BUILD')

let root = oldRoot
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg' }
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://x')
    const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1))
    const file = path.join(root, name)
    const info = await stat(file)
    const cache = name === 'index.html' || name === 'sw.js' || name === 'manifest.webmanifest' ? 'no-cache' : 'public, max-age=2592000, immutable'
    response.setHeader('Cache-Control', cache)
    response.setHeader('ETag', `"${info.mtimeNs}-${info.size}"`)
    response.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream')
    response.end(await readFile(file))
  } catch {
    response.writeHead(404).end()
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}/`

async function open(name, reload = true) {
  const context = await webkit.launchPersistentContext(path.join(work, name), { headless: true })
  const page = context.pages()[0] ?? await context.newPage()
  await page.goto(base)
  await page.waitForFunction(() => document.documentElement.dataset.swReady === '1', null, { timeout: 15_000 })
  if (reload) {
    await page.reload()
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
    await page.waitForFunction(() => document.documentElement.dataset.swReady === '1', null, { timeout: 15_000 })
  }
  return { context, page }
}

async function update(page) {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    await registration?.update()
  })
}

try {
  root = oldRoot
  const first = await open('first', false)
  if (await first.page.title() !== 'OLD BUILD') throw new Error('首次打开不是旧版')
  root = newRoot
  await update(first.page)
  await first.page.waitForFunction(() => document.title === 'NEW BUILD', null, { timeout: 10_000 })
  console.log('PASS 首次未受控页之后也能切到新版')
  await first.context.close()

  root = oldRoot
  const idle = await open('idle')
  root = newRoot
  await update(idle.page)
  await idle.page.waitForFunction(() => document.title === 'NEW BUILD', null, { timeout: 10_000 })
  console.log('PASS 空闲页自己切到新版')
  await idle.context.close()

  root = oldRoot
  const busy = await open('busy')
  await busy.page.evaluate(() => {
    const draft = document.createElement('textarea')
    draft.id = 'draft'
    const empty = document.createElement('input')
    empty.id = 'empty'
    document.body.append(draft, empty)
    empty.focus()
  })
  const draft = busy.page.locator('#draft')
  await draft.fill('写到一半')
  await busy.page.locator('#empty').focus()
  root = newRoot
  await update(busy.page)
  await busy.page.waitForFunction(() => document.documentElement.dataset.update === 'held', null, { timeout: 10_000 })
  await busy.page.getByText('发完这条就换上新版').waitFor({ timeout: 10_000 })
  if (await busy.page.title() !== 'OLD BUILD') throw new Error('有草稿时被刷新')
  const pending = await busy.page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting)
  if (!pending) throw new Error('草稿态没有等待中的 worker')
  console.log('PASS 有草稿时保留旧页并提示')
  await draft.fill('')
  await busy.page.waitForFunction(() => document.title === 'NEW BUILD', null, { timeout: 10_000 })
  console.log('PASS 发完后自己切到新版')
  await busy.context.close()
} finally {
  server.close()
  await rm(work, { recursive: true, force: true })
}
