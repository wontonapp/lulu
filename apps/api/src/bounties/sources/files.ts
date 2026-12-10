import { copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'

import type { Source, SourceProvider } from './types.js'

export const files: SourceProvider = {
  kind: 'file',
  owns(ref) { return ref.startsWith('deliverable:') },
  async list(ctx, userId, _bountyId, workTaskId) {
    const rows = ctx.db.raw.prepare(`SELECT d.*, t.title AS task_title FROM deliverables d JOIN tasks t ON t.id = d.task_id WHERE t.user_id = ? AND t.deleted_at IS NULL ORDER BY d.created_at DESC LIMIT 200`).all(userId) as unknown as { id: string; task_id: string; task_title: string; name: string; mime: string; size: number; path: string; created_at: number }[]
    return rows.map((row) => ({ kind: 'file', ref: `deliverable:${row.id}`, name: row.name, mime: row.mime, bytes: row.size, group: row.task_id === workTaskId ? 'task' : 'other_tasks', path: row.path, taskId: row.task_id, taskTitle: row.task_title, createdAt: new Date(row.created_at).toISOString() }))
  },
  async resolve(ctx, userId, _bountyId, ref) {
    if (!ref.startsWith('deliverable:')) return undefined
    const row = ctx.db.raw.prepare('SELECT d.*, t.title AS task_title FROM deliverables d JOIN tasks t ON t.id = d.task_id WHERE d.id = ? AND t.user_id = ? AND t.deleted_at IS NULL').get(ref.slice('deliverable:'.length), userId) as unknown as { id: string; task_id: string; task_title: string; name: string; mime: string; size: number; path: string; created_at: number } | undefined
    if (!row) return undefined
    return { kind: 'file' as const, ref: `deliverable:${row.id}`, name: row.name, mime: row.mime, bytes: row.size, group: 'other_tasks' as const, path: row.path, taskId: row.task_id, taskTitle: row.task_title, createdAt: new Date(row.created_at).toISOString() }
  },
  async copy(source, destination) {
    await mkdir(path.dirname(destination), { recursive: true })
    await copyFile(source.path, destination)
    return source.bytes
  },
}
