import { constants, createWriteStream } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { finished, pipeline } from 'node:stream/promises'
import type { Readable, Writable } from 'node:stream'

import yazl from 'yazl'

import { openBeneath, openRoot, relativeInside } from '@atelier/storage'

import type { Db, DeliverableRow, MessageRow, TaskRow } from './db.js'
import type { Paths } from './paths.js'
import { normalizeUpload } from './tasks.js'

function safeSegment(raw: string): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|\n\r\t]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || 'task'
}

function uniqueName(used: Map<string, number>, name: string): string {
  const count = (used.get(name) ?? 0) + 1
  used.set(name, count)
  if (count === 1) return name
  const ext = path.extname(name)
  return `${name.slice(0, name.length - ext.length)} (${count})${ext}`
}

function attachmentsOf(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string').map((entry) => normalizeUpload(entry) ?? '').filter((entry) => entry !== '')
      : []
  } catch {
    return []
  }
}

type ExportTask = TaskRow & { messages: MessageRow[]; deliverables: DeliverableRow[] }

function taskMarkdown(task: ExportTask, projectName: string | null, attachments: Map<string, string>, deliverables: Map<string, string>): string {
  const lines = [
    `# ${task.title}`,
    '',
    `- 创建时间：${new Date(task.created_at).toISOString()}`,
    `- 最后更新：${new Date(task.updated_at).toISOString()}`,
    `- 状态：${task.status}`,
    `- 项目：${projectName ?? '未归入项目'}`,
    '',
    '## 原话',
    '',
    task.prompt,
    '',
    '## 对话',
    '',
  ]
  for (const message of task.messages) {
    lines.push(`### ${message.role === 'user' ? '我' : '噜噜'} · ${new Date(message.created_at).toISOString()}`, '', message.text, '')
    for (const file of attachmentsOf(message.attachments)) {
      const exported = attachments.get(file)
      if (exported) lines.push(`- 附件：attachments/${exported}`)
    }
  }
  if (deliverables.size > 0) {
    lines.push('## 交付物', '')
    for (const exported of deliverables.values()) lines.push(`- deliverables/${exported}`)
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}

/**
 * Streams every live task owned by `user` as a zip. Nothing is staged on disk:
 * task text is generated into memory, files stream from the workspace.
 * Other users' tasks in shared projects are intentionally left out.
 */
export async function streamUserExport(db: Db, paths: Paths, user: { id: string; username: string }, output: Writable): Promise<void> {
  const zip = new yazl.ZipFile()
  zip.on('error', (error: Error) => (zip.outputStream as Readable).destroy(error))
  zip.outputStream.pipe(output)
  const done = finished(zip.outputStream)
  const staging = await mkdtemp(path.join(tmpdir(), 'atelier-export-'))
  let staged = 0

  // One file at a time is opened, streamed to staging and closed again, so a
  // large account does not hold one descriptor per file until the zip ends.
  const addFrom = async (root: Awaited<ReturnType<typeof openRoot>>, rel: string, name: string, mtime?: Date): Promise<void> => {
    const handle = await openBeneath(root.dir, rel, constants.O_RDONLY | constants.O_NONBLOCK)
    let file = ''
    try {
      const info = await handle.stat()
      if (!info.isFile()) return
      staged += 1
      file = path.join(staging, String(staged))
      await pipeline(handle.createReadStream({ autoClose: false }), createWriteStream(file))
      zip.addFile(file, name, { mtime: mtime ?? info.mtime, compress: info.size <= 8 * 1024 * 1024 })
    } finally {
      await handle.close().catch(() => undefined)
    }
  }
  const tasks = db.exportTasks(user.id)
  zip.addBuffer(
    Buffer.from(`噜噜数据导出\n账号：${user.username}\n生成时间：${new Date().toISOString()}\n\n每个对话一个文件夹：task.md 是原话和对话，attachments/ 是上传的附件，deliverables/ 是交付物。\n`),
    '导出说明.txt',
  )

  for (const [index, task] of tasks.entries()) {
    const folder = `tasks/${new Date(task.created_at).toISOString().slice(0, 10)}-${String(index + 1).padStart(3, '0')}-${safeSegment(task.title)}-${task.id.slice(0, 8)}/`
    const usedAttachments = new Map<string, number>()
    const usedDeliverables = new Map<string, number>()
    const attachmentNames = new Map<string, string>()
    const deliverableNames = new Map<string, string>()

    for (const message of task.messages) {
      for (const file of attachmentsOf(message.attachments)) {
        if (attachmentNames.has(file)) continue
        const name = uniqueName(usedAttachments, path.basename(file))
        const taskDir = paths.task(task.user_id, task.id)
        const real = await paths.resolveReal(task.user_id, task.id, file).catch(() => '')
        const root = await openRoot(taskDir).catch(() => null)
        if (!root) continue
        const inner = real ? relativeInside(root.real, real) : null
        try {
          if (inner === null) continue
          await addFrom(root, inner, `${folder}attachments/${name}`)
          attachmentNames.set(file, name)
        } catch {
          continue
        } finally {
          await root.dir.close().catch(() => undefined)
        }
      }
    }
    for (const deliverable of task.deliverables) {
      const base = await realpath(paths.deliverable(task.id)).catch(() => '')
      const absolute = await realpath(deliverable.path).catch(() => '')
      const rel = base && relativeInside(base, absolute)
      if (!absolute || !rel) continue
      const root = await openRoot(base)
      try {
        const name = uniqueName(usedDeliverables, path.basename(deliverable.name))
        await addFrom(root, rel, `${folder}deliverables/${name}`)
        deliverableNames.set(deliverable.path, name)
      } catch {
        continue
      } finally {
        await root.dir.close().catch(() => undefined)
      }
    }

    zip.addBuffer(Buffer.from(taskMarkdown(task, db.project(task.project_id ?? '')?.name ?? null, attachmentNames, deliverableNames)), `${folder}task.md`)
  }

  zip.end()
  try {
    await done
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}
