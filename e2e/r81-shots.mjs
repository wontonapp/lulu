import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'

const base = 'http://127.0.0.1:3421'
const groupId = process.env.GROUP
const out = process.env.OUT
const browser = await chromium.launch()
for (const [name, viewport, scheme] of [
  ['phone-light', { width: 390, height: 844 }, 'light'],
  ['phone-dark', { width: 390, height: 844 }, 'dark'],
  ['desktop-light', { width: 1440, height: 900 }, 'light'],
  ['desktop-dark', { width: 1440, height: 900 }, 'dark'],
]) {
  const context = await browser.newContext({ viewport, colorScheme: scheme })
  const page = await context.newPage()
  await page.goto(`${base}/login`)
  await page.fill('input[name="username"]', 'owner')
  await page.fill('input[name="password"]', 'password-123')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1500)
  await page.goto(`${base}/group/${groupId}`)
  await page.waitForTimeout(1500)
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: false })
  if (name === 'phone-light' || name === 'desktop-light') {
    const settings = page.getByRole('button', { name: /设置|群设置/ }).first()
    if (await settings.count()) {
      await settings.click()
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${out}/${name}-settings.png`, fullPage: false })
    }
  }
  await context.close()
}
await browser.close()
console.log('shots done')
