#!/usr/bin/env node
// Writes a .gz next to every compressible build file. The edge nginx has
// gzip_static but not the third-party brotli module, so this is the path to
// fewer bytes without changing the image; nginx picks the .gz whenever the
// client accepts gzip.
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const root = path.resolve(import.meta.dirname, '..', 'dist')
const TYPES = new Set(['.js', '.mjs', '.css', '.svg', '.json', '.html', '.webmanifest', '.txt'])
const MIN_BYTES = 1024

async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await walk(full)
      continue
    }
    if (!entry.isFile() || entry.name.endsWith('.gz') || !TYPES.has(path.extname(entry.name))) continue
    const info = await stat(full)
    if (info.size < MIN_BYTES) continue
    await writeFile(`${full}.gz`, gzipSync(await readFile(full), { level: 9 }))
  }
}

await walk(root)
