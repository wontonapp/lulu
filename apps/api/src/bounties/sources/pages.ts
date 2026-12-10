import { stat } from 'node:fs/promises'
import path from 'node:path'

import { copyTreeSafe } from '@atelier/storage'

import type { SourceProvider } from './types.js'

export const pages: SourceProvider = {
  kind: 'page_version',
  owns(ref) { return ref.includes('@') },
  async list(ctx, userId) {
    const rows = ctx.db.raw.prepare(`SELECT p.id, p.title, v.version, v.bytes, v.created_at FROM pages p JOIN page_versions v ON v.page_id = p.id WHERE p.owner_id = ? AND p.deleted_at IS NULL AND v.status = 'final' ORDER BY v.created_at DESC LIMIT 200`).all(userId) as unknown as { id: string; title: string; version: number; bytes: number; created_at: number }[]
    const out = []
    for (const row of rows) {
      const dir = path.join(ctx.artifactsDir!, 'pages', row.id, `v${row.version}`)
      if (!(await stat(dir).catch(() => undefined))) continue
      out.push({ kind: 'page_version' as const, ref: `${row.id}@${row.version}`, name: `${row.title} 第 ${row.version} 版`, mime: 'text/html', bytes: row.bytes, group: 'pages' as const, path: dir, createdAt: new Date(row.created_at).toISOString() })
    }
    return out
  },
  async resolve(ctx, userId, _bountyId, ref) {
    const parts = ref.split('@')
    if (parts.length !== 2 || !/^[1-9]\d*$/.test(parts[1]!)) return undefined
    const pageId = parts[0]
    if (!pageId) return undefined
    const version = Number(parts[1]!)
    const row = ctx.db.raw.prepare("SELECT p.id, p.title, v.version, v.bytes, v.created_at FROM pages p JOIN page_versions v ON v.page_id = p.id WHERE p.id = ? AND p.owner_id = ? AND v.version = ? AND p.deleted_at IS NULL AND v.status = 'final'").get(pageId, userId, version) as unknown as { id: string; title: string; version: number; bytes: number; created_at: number } | undefined
    if (!row) return undefined
    const dir = path.join(ctx.artifactsDir!, 'pages', row.id, `v${row.version}`)
    if (!(await stat(dir).catch(() => undefined))) return undefined
    return { kind: 'page_version' as const, ref: `${row.id}@${row.version}`, name: `${row.title} 第 ${row.version} 版`, mime: 'text/html', bytes: row.bytes, group: 'pages' as const, path: dir, createdAt: new Date(row.created_at).toISOString() }
  },
  async copy(source, destination) {
    await copyTreeSafe(source.path, destination, { dirMode: 0o755, fileMode: 0o644 })
    return source.bytes
  },
}
