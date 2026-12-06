import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import type { MessageRow } from '../src/db.js'
import { Paths } from '../src/paths.js'
import { messageContent } from '../src/tasks.js'

const dirs: string[] = []

async function workspace(): Promise<{ paths: Paths; userId: string; taskId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-vision-'))
  dirs.push(dir)
  const paths = new Paths({ storageRoot: dir } as ApiConfig)
  const userId = 'user-1'
  const taskId = 'task-1'
  await paths.ensure(userId, taskId)
  return { paths, userId, taskId }
}

function row(text: string, attachments: string[]): MessageRow {
  return { text, attachments: JSON.stringify(attachments) } as MessageRow
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('messageContent', () => {
  it('attaches image files as model image parts, after the text', async () => {
    const { paths, userId, taskId } = await workspace()
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
    await writeFile(path.join(paths.task(userId, taskId), 'uploads', '发票.PNG'), bytes)
    const content = await messageContent(paths, userId, taskId, row('合同金额和发票对得上吗', ['uploads/发票.PNG']))
    expect(Array.isArray(content)).toBe(true)
    const parts = content as { type: string; text?: string; mediaType?: string; data?: { data: Buffer } }[]
    expect(parts[0]).toEqual({ type: 'text', text: '合同金额和发票对得上吗' })
    expect(parts[1]).toMatchObject({ type: 'file', mediaType: 'image/png' })
    expect(Buffer.compare(parts[1]!.data!.data, bytes)).toBe(0)
  })

  it('adds a short note for an attachment whose header is not the claimed format', async () => {
    const { paths, userId, taskId } = await workspace()
    await writeFile(path.join(paths.task(userId, taskId), 'uploads', '明细.xlsx'), 'x')
    const content = (await messageContent(paths, userId, taskId, row('汇总一下', ['uploads/明细.xlsx']))) as string
    expect(content).toContain('汇总一下')
    expect(content).toContain('附件 uploads/明细.xlsx 看起来打不开')
    expect(content).toContain('能重新导出一份吗')
  })

  it('leaves a valid office attachment alone', async () => {
    const { paths, userId, taskId } = await workspace()
    await writeFile(path.join(paths.task(userId, taskId), 'uploads', '明细.xlsx'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 1]))
    expect(await messageContent(paths, userId, taskId, row('汇总一下', ['uploads/明细.xlsx']))).toBe('汇总一下')
  })

  it('skips images larger than the model budget with a note', async () => {
    const { paths, userId, taskId } = await workspace()
    await writeFile(path.join(paths.task(userId, taskId), 'uploads', 'big.png'), Buffer.alloc(8 * 1024 * 1024 + 1))
    expect(await messageContent(paths, userId, taskId, row('看看', ['uploads/big.png']))).toContain('超过 8 MB')
  })

  it('turns an iPhone HEIC photo into a JPEG image part', async () => {
    const { paths, userId, taskId } = await workspace()
    const bytes = await readFile(path.join(import.meta.dirname, 'fixtures', 'iphone-photo.heic'))
    await writeFile(path.join(paths.task(userId, taskId), 'uploads', '花束.heic'), bytes)
    const content = (await messageContent(paths, userId, taskId, row('看看这束花', ['uploads/花束.heic']))) as { type: string; mediaType?: string }[]
    expect(content[0]).toEqual({ type: 'text', text: '看看这束花' })
    expect(content[1]).toMatchObject({ type: 'file', mediaType: 'image/jpeg' })
  }, 30_000)

  it('attaches the first pages of a scan and tells the model to read them as images', async () => {
    const { paths, userId, taskId } = await workspace()
    const bytes = await readFile(path.join(import.meta.dirname, 'fixtures', '扫描件-进货单.pdf'))
    await writeFile(path.join(paths.task(userId, taskId), 'uploads', '进货单.pdf'), bytes)
    const content = (await messageContent(paths, userId, taskId, row('整理一下', ['uploads/进货单.pdf']))) as { type: string; text?: string; mediaType?: string }[]
    expect(content[0]!.text).toContain('是扫描件')
    expect(content.filter((part) => part.mediaType === 'image/jpeg')).toHaveLength(2)
  }, 60_000)

  it('says an encrypted PDF needs its password removed', async () => {
    const { paths, userId, taskId } = await workspace()
    const bytes = await readFile(path.join(import.meta.dirname, 'fixtures', '加密-进货单.pdf'))
    await writeFile(path.join(paths.task(userId, taskId), 'uploads', '加密.pdf'), bytes)
    const content = (await messageContent(paths, userId, taskId, row('看看', ['uploads/加密.pdf']))) as string
    expect(content).toContain('加了密码')
    expect(content).toContain('不带密码')
  })

  it('flags empty files, archives and a renamed image', async () => {
    const { paths, userId, taskId } = await workspace()
    const dir = path.join(paths.task(userId, taskId), 'uploads')
    await writeFile(path.join(dir, '空.txt'), '')
    await writeFile(path.join(dir, '资料.zip'), Buffer.from('PK'))
    await writeFile(path.join(dir, '其实是图片.pdf'), Buffer.from([0xff, 0xd8, 0xff, 1]))
    const content = (await messageContent(paths, userId, taskId, row('看看', ['uploads/空.txt', 'uploads/资料.zip', 'uploads/其实是图片.pdf']))) as string
    expect(content).toContain('空文件')
    expect(content).toContain('压缩包')
    expect(content).toContain('打不开')
  })
})


describe('attachments through outside links', () => {
  it('notes a linked iPhone photo instead of attaching the host bytes', async () => {
    const { paths, userId, taskId } = await workspace()
    await symlink(path.join(import.meta.dirname, 'fixtures', 'iphone-photo.heic'), path.join(paths.task(userId, taskId), 'uploads', '花束.heic'))
    const content = await messageContent(paths, userId, taskId, row('看看这束花', ['uploads/花束.heic']))
    expect(content).toContain('附件 uploads/花束.heic 指向任务目录外面（符号链接），没传给模型。')
  })

  it('notes a linked Office file instead of converting it', async () => {
    const { paths, userId, taskId } = await workspace()
    await symlink(path.join(import.meta.dirname, 'fixtures', 'office.xlsx'), path.join(paths.task(userId, taskId), 'uploads', '进货单.xlsx'))
    const content = await messageContent(paths, userId, taskId, row('整理一下', ['uploads/进货单.xlsx']))
    expect(content).toContain('附件 uploads/进货单.xlsx 指向任务目录外面（符号链接），没传给模型。')
  })
})