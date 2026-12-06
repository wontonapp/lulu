#!/usr/bin/env node
// Screenshots for the WeChat settings states. Usage:
//   node scripts/r30-shots.mjs <outdir> <web> <api> <fake> <db> <password>
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'

import { chromium } from 'playwright'

const [out, web, api, fake, db, password] = process.argv.slice(2)
if (!out || !web || !api || !fake || !db || !password) {
  console.error('usage: r30-shots.mjs <outdir> <web> <api> <fake> <db> <password>')
  process.exit(2)
}
await mkdir(out, { recursive: true })

const login = await fetch(`${api}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'ui-a', password }),
})
if (!login.ok) throw new Error(`login ${login.status}`)
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]

const browser = await chromium.launch()
const views = [
  { name: '390-light', width: 390, height: 844, theme: 'light' },
  { name: '390-dark', width: 390, height: 844, theme: 'dark' },
  { name: '1440-light', width: 1440, height: 900, theme: 'light' },
]

async function open(width, height, theme) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 })
  await context.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: web }])
  const page = await context.newPage()
  await page.addInitScript((choice) => localStorage.setItem('atelier-theme', choice), theme)
  await page.goto(`${web}/settings`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(600)
  if (!(await page.getByText('微信', { exact: true }).count())) {
    await page.goto(`${web}/me`, { waitUntil: 'domcontentloaded' })
    await page.getByText('设置', { exact: true }).first().click()
    await page.waitForTimeout(400)
  }
  const tab = page.getByRole('tab', { name: '微信', exact: true })
  if (await tab.count()) await tab.click()
  else {
    const row = page.getByText('微信', { exact: true }).first()
    if (await row.count()) await row.click()
    else throw new Error('微信 section not found')
  }
  await page.waitForTimeout(300)
  return { context, page }
}

async function shots(state) {
  for (const view of views) {
    const { context, page } = await open(view.width, view.height, view.theme)
    await page.screenshot({ path: path.join(out, `${state}-${view.name}.png`), fullPage: true })
    await context.close()
    console.log(`${state} ${view.name}`)
  }
}

async function control(body) {
  await fetch(`${fake}/__control`, { method: 'POST', body: JSON.stringify(body) })
}

async function sql(statement) {
  execFileSync('sqlite3', [db, statement])
}

const driver = await open(390, 844, 'light')
await driver.context.close()

await shots('01-unlinked')

const clicker = await open(390, 844, 'light')
await clicker.page.getByRole('button', { name: '连微信' }).click()
await clicker.page.getByAltText('微信登录二维码').waitFor()
await clicker.context.close()
await shots('02-qr')

await control({ status: 'need_verifycode' })
await shots('03-pin')

await control({ status: 'confirmed' })
const connected = await open(390, 844, 'light')
await connected.page.getByText(/已连接/).waitFor({ timeout: 8_000 })
await connected.context.close()
await shots('04-connected')

await control({ status: 'need_verifycode' })
await sql("UPDATE wechat_links SET status='expired', error_category='session_expired', error_message='微信登录过期了'")
await shots('05-expired')

await control({ updatesFail: true })
await sql("UPDATE wechat_links SET status='error', error_category='connect_failed', error_message='连不上微信'")
await shots('06-error')

await browser.close()
