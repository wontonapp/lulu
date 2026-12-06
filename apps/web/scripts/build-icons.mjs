// Regenerates every icon from brand/zing-logo.svg. Replace that one file, run
// `npm run icons -w @cellar/web`, and commit the generated output.
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import sharp from 'sharp'

const dir = path.resolve(import.meta.dirname, '..')
const source = path.join(dir, 'brand', 'zing-logo.svg')
const out = path.join(dir, 'public')
// Maskable padding: the logo's own background colour, so the safe-zone border is invisible.
const background = '#cacbd0'

const svg = await readFile(source)
// The source embeds a JPEG; a 128 px WebP keeps the same SVG shape at a
// fraction of the bytes the phone has to fetch before first paint.
const jpeg = Buffer.from(/base64,([^"']+)/.exec(svg.toString())?.[1] ?? '', 'base64')
if (jpeg.length > 0) {
  const webp = await sharp(jpeg).resize(128, 128, { fit: 'cover' }).webp({ quality: 82 }).toBuffer()
  await writeFile(
    path.join(out, 'icon.svg'),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><title>噜噜</title><image width="64" height="64" href="data:image/webp;base64,${webp.toString('base64')}"/></svg>`,
  )
} else {
  await writeFile(path.join(out, 'icon.svg'), svg)
}

async function webp(size, maskable = false) {
  const inner = maskable ? Math.round(size * 0.8) : size
  const edge = size - inner
  const edgeTop = Math.floor(edge / 2)
  return sharp(svg, { density: Math.max(72, Math.round((size / 64) * 72)) })
    .resize(inner, inner)
    .extend({ top: edgeTop, bottom: edge - edgeTop, left: edgeTop, right: edge - edgeTop, background })
    .webp({ quality: 82 })
    .toBuffer()
}

async function png(size, maskable = false) {
  const inner = maskable ? Math.round(size * 0.8) : size
  const edge = size - inner
  const edgeTop = Math.floor(edge / 2)
  return sharp(svg, { density: Math.max(72, Math.round((size / 64) * 72)) })
    .resize(inner, inner)
    .extend({ top: edgeTop, bottom: edge - edgeTop, left: edgeTop, right: edge - edgeTop, background })
    .png()
    .toBuffer()
}

const targets = [
  ['favicon-32.png', await png(32)],
  ['apple-touch-icon.png', await png(180)],
  ['icon-192.webp', await webp(192)],
  ['icon-512.webp', await webp(512)],
  ['icon-maskable-512.webp', await webp(512, true)],
  ['icon-192.png', await png(192)],
  ['icon-512.png', await png(512)],
  ['icon-maskable-512.png', await png(512, true)],
]
for (const [name, data] of targets) await writeFile(path.join(out, name), data)

// .ico container with 16/32/48 PNG entries.
const entries = await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await png(size) })))
const header = Buffer.alloc(6 + entries.length * 16)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(entries.length, 4)
let offset = header.length
entries.forEach(({ size, data }, index) => {
  const at = 6 + index * 16
  header.writeUInt8(size, at)
  header.writeUInt8(size, at + 1)
  header.writeUInt16LE(1, at + 4)
  header.writeUInt16LE(32, at + 6)
  header.writeUInt32LE(data.length, at + 8)
  header.writeUInt32LE(offset, at + 12)
  offset += data.length
})
await writeFile(path.join(out, 'favicon.ico'), Buffer.concat([header, ...entries.map((entry) => entry.data)]))
