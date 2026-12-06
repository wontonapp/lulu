#!/usr/bin/env node
// HTML -> PDF via Chromium's print pipeline, for reports with CJK text.
// Usage: print.mjs [path|url] out.pdf   (run through run-print.sh for runtime flags)
import { chromium } from 'playwright'
import path from 'node:path'

const target = process.argv[2]
const out = process.argv[3]
if (!target || !out) {
  console.error('usage: run-print.sh <html|url> <out.pdf>')
  process.exit(2)
}

const args = (process.env.CHROMIUM_ARGS ?? '').split(/\s+/).filter(Boolean)
const browser = await chromium.launch({ args })
try {
  const page = await browser.newPage()
  const url = /^(https?|file|data):/.test(target) ? target : `file://${path.resolve(target)}`
  await page.goto(url, { waitUntil: 'load', timeout: 30_000 })
  await page.emulateMedia({ media: 'print' })
  await page.pdf({ path: path.resolve(out), format: 'A4', printBackground: true, margin: { top: '18mm', bottom: '18mm', left: '16mm', right: '16mm' } })
  console.log(`pdf ${out}`)
} finally {
  await browser.close()
}
