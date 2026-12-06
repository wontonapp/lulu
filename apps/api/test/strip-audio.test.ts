import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { afterEach, describe, expect, it } from 'vitest'

import { makeAudioClip, makeClip } from './mint-helpers.js'

const run = promisify(execFile)
const script = fileURLToPath(new URL('../../../scripts/strip-audio.sh', import.meta.url))
const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function streamsOf(file: string): Promise<string[]> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', file])
  return (JSON.parse(stdout) as { streams?: { codec_type?: string }[] }).streams?.map((stream) => stream.codec_type ?? '') ?? []
}

/** Hash of every decoded frame, so any picture change shows up. */
async function videoDigest(file: string): Promise<string> {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v:0', '-f', 'md5', '-'], { encoding: 'utf8' })
  return stdout.trim()
}

async function frameCount(file: string): Promise<string> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file])
  return stdout.trim()
}

async function digest(file: string): Promise<string> {
  return createHash('sha256').update(await readFile(file)).digest('hex')
}

describe('strip-audio.sh', () => {
  it('silences only voiced clips in a plain directory and keeps a backup', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'strip-audio-'))
    dirs.push(root)
    const voiced = await makeAudioClip(root)
    const silent = await makeClip(root)
    const later = await makeAudioClip(root)
    const beforeFrames = await frameCount(voiced)
    const beforePicture = await videoDigest(voiced)
    const silentBefore = await digest(silent)

    // A backup that already exists must stay as it is.
    await mkdir(`${root}.bak-a69b`, { recursive: true })
    await writeFile(`${root}.bak-a69b/${path.basename(voiced)}`, 'older backup')

    const first = await run('bash', [script, root], { encoding: 'utf8' })
    expect(first.stdout).toContain('去掉 2 段音轨')
    expect(await readFile(`${root}.bak-a69b/${path.basename(voiced)}`, 'utf8')).toBe('older backup')
    expect(await streamsOf(`${root}.bak-a69b/${path.basename(later)}`)).toContain('audio')

    const streams = await streamsOf(voiced)
    expect(streams).toContain('video')
    expect(streams).not.toContain('audio')
    expect(await frameCount(voiced)).toBe(beforeFrames)
    expect(await videoDigest(voiced)).toBe(beforePicture)
    expect(await digest(silent)).toBe(silentBefore)

    const voicedAgain = await digest(voiced)
    const second = await run('bash', [script, root], { encoding: 'utf8' })
    expect(second.stdout).toContain('去掉 0 段音轨')
    expect(await digest(voiced)).toBe(voicedAgain)
    expect(await digest(silent)).toBe(silentBefore)
  }, 60_000)

  it('refuses a data directory without a media tree', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'strip-audio-'))
    dirs.push(root)
    const db = path.join(root, 'test.db')
    await run('sqlite3', [db, 'CREATE TABLE gen_files (path TEXT); CREATE TABLE gen_jobs (state TEXT); CREATE TABLE mint_attempts (state TEXT);'])
    await expect(run('bash', [script, '--db', db, root])).rejects.toThrow()
  })

  it('updates gen_files bytes and sha256, skips rows it does not have, and stays idempotent', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'strip-audio-'))
    dirs.push(root)
    const media = path.join(root, 'mint', 'media')
    await mkdir(media, { recursive: true })
    const voiced = await makeAudioClip(media)
    const silent = await makeClip(media)
    const orphan = await makeAudioClip(media)
    const db = path.join(root, 'test.db')
    await run('sqlite3', [db, `CREATE TABLE gen_files (id TEXT PRIMARY KEY, path TEXT, name TEXT, mime TEXT, bytes INTEGER, sha256 TEXT, created_at INTEGER);
      CREATE TABLE gen_jobs (id TEXT PRIMARY KEY, state TEXT);
      CREATE TABLE mint_attempts (id TEXT PRIMARY KEY, state TEXT);
      INSERT INTO gen_files VALUES ('f1', '${voiced}', '1.mp4', 'video/mp4', 1, 'old', 0);
      INSERT INTO gen_jobs VALUES ('j1', 'running');`])

    const beforeFrames = await frameCount(voiced)
    const beforePicture = await videoDigest(voiced)
    const silentBefore = await digest(silent)
    const running = await run('bash', [script, '--db', db, root], { encoding: 'utf8' }).catch((error: { code?: number }) => error)
    expect((running as { code?: number }).code).toBe(3)
    expect(await streamsOf(voiced)).toContain('audio')

    await run('sqlite3', [db, "UPDATE gen_jobs SET state = 'done' WHERE id = 'j1'"])
    const first = await run('bash', [script, '--db', db, root], { encoding: 'utf8' })
    expect(first.stdout).toContain('去掉 2 段音轨')
    expect(first.stdout).toContain('更新 1 个文件的元数据，1 个文件库里没有对应行')
    expect(first.stdout).toContain(`库里没有对应行：${orphan}`)
    expect(await streamsOf(voiced)).not.toContain('audio')
    expect(await frameCount(voiced)).toBe(beforeFrames)
    expect(await videoDigest(voiced)).toBe(beforePicture)
    expect(await digest(silent)).toBe(silentBefore)
    const row = await run('sqlite3', [db, `SELECT bytes, sha256 FROM gen_files WHERE id = 'f1'`], { encoding: 'utf8' })
    const [bytes, hash] = row.stdout.trim().split('|')
    expect(Number(bytes)).toBe((await readFile(voiced)).length)
    expect(hash).toBe(await digest(voiced))

    const voicedAgain = await digest(voiced)
    const dbAgain = await digest(db)
    const second = await run('bash', [script, '--db', db, root], { encoding: 'utf8' })
    expect(second.stdout).toContain('去掉 0 段音轨')
    expect(await digest(voiced)).toBe(voicedAgain)
    expect(await digest(db)).toBe(dbAgain)
  }, 60_000)
})
