// The pets page tab bar stays on one row at 360, 390 and 1440 wide: labels on one line, tabs side by side without
// overlap and inside the bar; a fifth, long tab added by the script is not squeezed over its neighbours and the bar
// pans on a phone instead. Signs up its own throwaway account.
// Needs a built web app that proxies /api to a throwaway instance: BASE=http://127.0.0.1:<port> node e2e/pets-tabs-one-row.mjs
import { chromium } from 'playwright'
import { randomBytes } from 'node:crypto'

const BASE = process.env.BASE
if (!BASE) throw new Error('给 BASE')

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
const page = await context.newPage()
const registered = await page.request.post(`${BASE}/api/auth/register`, { data: { username: `tabs-${Date.now()}`, password: randomBytes(12).toString('hex'), displayName: '标签' } })
if (!registered.ok()) throw new Error(`register ${registered.status()}`)
// A fresh account is offered the starter picker on /pets; the shop shows the same tab bar.
await page.goto(`${BASE}/pets/shop`)
await page.locator('nav[aria-label="噜噜专区"] a').first().waitFor({ timeout: 20_000 })

const failures = []
const expect = (ok, text) => { if (!ok) failures.push(text) }

// Rows measured in the page: every tab, its label's lines and the bar around them.
const measure = () => page.locator('nav[aria-label="噜噜专区"]').evaluate((nav) => {
  const bar = nav.getBoundingClientRect()
  return {
    pans: nav.scrollWidth - nav.clientWidth,
    bar: { left: bar.left, right: bar.right },
    tabs: [...nav.querySelectorAll('a')].map((one) => {
      const box = one.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(one)
      const text = document.createTreeWalker(one, NodeFilter.SHOW_TEXT)
      const first = text.nextNode()
      range.setStart(first, 0)
      range.setEnd(first, first.length)
      const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size
      return { text: first.data.trim(), top: Math.round(box.top * 2) / 2, left: box.left, right: box.right, lines, labelLeft: range.getBoundingClientRect().left, labelRight: range.getBoundingClientRect().right }
    }),
  }
})

function judge(width, label, rows, { sameRow }) {
  const tabs = [...rows.tabs].sort((a, b) => a.left - b.left)
  if (sameRow) expect(new Set(tabs.map((one) => one.top)).size === 1, `${width} ${label}: tabs are on more than one row`)
  for (const one of tabs) {
    expect(one.lines === 1, `${width} ${label}: "${one.text}" wraps inside its tab`)
    expect(one.labelLeft >= one.left - 0.5 && one.labelRight <= one.right + 0.5, `${width} ${label}: "${one.text}" sticks out of its tab`)
  }
  tabs.slice(1).forEach((one, i) => expect(tabs[i].right <= one.left + 0.5, `${width} ${label}: "${tabs[i].text}" overlaps "${one.text}"`))
}

for (const [width, height] of [[360, 780], [390, 844], [1440, 900]]) {
  await page.setViewportSize({ width, height })
  await page.waitForTimeout(300)
  const rows = await measure()
  expect(rows.tabs.length >= 4, `${width}: only ${rows.tabs.length} tabs`)
  judge(width, 'as shipped', rows, { sameRow: true })
  for (const one of rows.tabs) expect(one.left >= rows.bar.left - 0.5 && one.right <= rows.bar.right + 0.5, `${width}: "${one.text}" is outside the bar`)
  expect(rows.pans <= 0, `${width}: the bar pans sideways with ${rows.tabs.length} tabs`)

  // A fifth tab, made in the page for this check only.
  await page.locator('nav[aria-label="噜噜专区"]').evaluate((nav) => {
    const extra = nav.querySelector('a').cloneNode(true)
    extra.textContent = '一个特别特别特别特别长的标签名字'
    extra.removeAttribute('href')
    extra.dataset.extra = '1'
    nav.append(extra)
  })
  const crowded = await measure()
  judge(width, 'with a fifth tab', crowded, { sameRow: true })
  if (width < 768) expect(crowded.pans > 0, `${width}: five tabs neither fit nor pan`)
  await page.locator('nav[aria-label="噜噜专区"] [data-extra]').evaluate((one) => one.remove())
}

await browser.close()
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log('OK')
