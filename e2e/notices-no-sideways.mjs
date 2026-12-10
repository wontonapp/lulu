// A notice whose body is one long unbroken link wraps inside its two lines instead of
// being cut off sideways or widening the page, and stays within two lines, at every phone width and on a desktop.
// Needs a throwaway API/web pair and its SQLite path: BASE=... DB=... node e2e/notices-no-sideways.mjs
import { chromium } from 'playwright'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'

const BASE = process.env.BASE
const DB = process.env.DB
if (!BASE || !DB) throw new Error('给 BASE 和 DB')
const link = `https://example.com/${'a1b2c3d4e5'.repeat(28)}`

const browser = await chromium.launch()
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  const registered = await page.request.post(`${BASE}/api/auth/register`, { data: { username: `notices-${Date.now()}`, password: randomBytes(12).toString('hex'), displayName: '长链接' } })
  if (!registered.ok()) throw new Error(`register ${registered.status()}`)
  const userId = (await registered.json()).user.id
  await page.request.get(`${BASE}/api/agent`)
  const db = new DatabaseSync(DB)
  db.exec('PRAGMA busy_timeout = 5000')
  try {
    db.prepare('INSERT INTO notifications (id, user_id, kind, title, body, created_at) VALUES (?,?,?,?,?,?)').run(randomUUID(), userId, 'system', '一条带长链接的通知', link, Date.now())
  } finally {
    db.close()
  }
  for (const [width, height] of [[360, 780], [375, 812], [390, 844], [430, 932], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    await page.goto(`${BASE}/notifications`)
    const body = page.getByText(link.slice(0, 40))
    await body.waitFor({ timeout: 20_000 })
    const seen = await body.evaluate((node) => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cut: node.scrollWidth - node.clientWidth,
      height: node.clientHeight,
      line: parseFloat(getComputedStyle(node).lineHeight) || parseFloat(getComputedStyle(node).fontSize) * 1.5,
    }))
    if (seen.page !== 0) throw new Error(`${width}: 整页能横向滚（多出 ${seen.page}）`)
    if (seen.cut > 1) throw new Error(`${width}: 通知正文被横着截掉（内容比框宽 ${seen.cut}）`)
    if (seen.height > seen.line * 2 + 2) throw new Error(`${width}: 通知正文超过两行（高 ${seen.height}，行高 ${seen.line}）`)
    console.log(`${width}: ok`)
  }
} finally {
  await browser.close()
}
