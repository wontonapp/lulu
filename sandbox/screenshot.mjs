#!/usr/bin/env node
// Screenshot helper used by run-browser.sh and the image smoke test.
// Usage: screenshot.mjs [url|path] [out.png]
//
// Chromium args come from CHROMIUM_ARGS (space separated), so the launcher is
// the only place that knows about runtime quirks. Default page is inline, which
// keeps the smoke test independent of egress.
import { chromium } from 'playwright'
import path from 'node:path'

const target = process.argv[2] ?? 'data:text/html,<h1>ok</h1>'
const out = path.resolve(process.argv[3] ?? '/workspace/public/screenshot.png')
const args = (process.env.CHROMIUM_ARGS ?? '').split(/\s+/).filter(Boolean)

const browser = await chromium.launch({ args })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  if (/^(https?|file|data):/.test(target)) {
    await page.goto(target, { waitUntil: 'load', timeout: 30_000 })
  } else {
    await page.goto(`file://${path.resolve(target)}`, { waitUntil: 'load' })
  }
  await page.screenshot({ path: out })
  console.log(`screenshot ${out} (${args.join(' ') || 'default flags'})`)
} finally {
  await browser.close()
}
