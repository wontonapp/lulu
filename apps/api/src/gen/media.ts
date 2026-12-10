import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { constants, createReadStream, existsSync, rmSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import type { FastifyReply, FastifyRequest } from 'fastify'

import { prepareContent } from '../content-headers.js'

import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'

const run = promisify(execFile)
const MIME: Record<string, string> = { mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
/** First hit wins; a box without CJK falls back to fontconfig's default. */
const FONT_CANDIDATES = [
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
]

export interface GenFile {
  id: string
  path: string
  name: string
  mime: string
  bytes: number
  sha256: string
  item_id: string | null
  draft_id: string | null
  order_id: string | null
  pet_id: string | null
  created_at: number
}

interface FileMeta {
  name: string
  mime: string
  itemId?: string | null
  draftId?: string | null
  orderId?: string | null
  petId?: string | null
}

/** Clean originals, watermarked previews, covers and vision frames. */
export class MintMedia {
  readonly #db: Db
  readonly #dir: string
  readonly #ffmpeg: string
  /** Content-addressed home of derived images; the key carries tool version and args. */
  readonly #cache: string
  readonly #cacheBytes: number
  #ffmpegVersion = ''
  #ffprobeVersion = ''
  #writes = 0

  constructor(db: Db, dir: string, ffmpeg: string, cacheDir = path.join(dir, '.derived'), cacheBytes = 256 * 1024 * 1024) {
    this.#db = db
    this.#dir = path.join(dir, 'media')
    this.#ffmpeg = ffmpeg
    this.#cache = cacheDir
    this.#cacheBytes = cacheBytes
  }

  async init(): Promise<void> {
    await mkdir(this.#dir, { recursive: true, mode: 0o777 })
    await mkdir(this.#cache, { recursive: true })
    // Every test instance would otherwise spawn three ffmpeg probes; global
    // setup already ran them and hands the versions over.
    if (process.env.ZING_TEST_MEDIA_OK === '1') {
      this.#ffmpegVersion = process.env.ZING_TEST_FFMPEG_VERSION ?? ''
      this.#ffprobeVersion = process.env.ZING_TEST_FFPROBE_VERSION ?? ''
      return
    }
    try {
      this.#ffmpegVersion = (await run(this.#ffmpeg, ['-version'], { timeout: 5_000 })).stdout.split('\n')[0] ?? ''
      this.#ffprobeVersion = (await run('ffprobe', ['-version'], { timeout: 5_000 })).stdout.split('\n')[0] ?? ''
    } catch {
      throw new Error(`ffmpeg/ffprobe not runnable (${this.#ffmpeg}); previews and covers need both`)
    }
    const font = FONT_CANDIDATES.find((candidate) => existsSync(candidate))
    if (!font) throw new Error('no CJK font for the 草稿 watermark (install fonts-noto-cjk)')
    const probe = path.join(os.tmpdir(), `mint-drawtext-${randomUUID()}.mp4`)
    try {
      await run(this.#ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=0.2', '-vf', `drawtext=${this.#font()[0]}:text=草稿`, '-frames:v', '1', probe], { timeout: 20_000 })
    } catch {
      throw new Error('ffmpeg has no drawtext filter; the 草稿 watermark needs it')
    } finally {
      await rm(probe, { force: true })
    }
  }

  get dir(): string {
    return this.#dir
  }

  pathOf(row: GenFile): string {
    return row.path
  }

  file(id: string): GenFile | undefined {
    return this.#db.raw.prepare('SELECT * FROM gen_files WHERE id = ?').get(id) as unknown as GenFile | undefined
  }

  async hash(file: string): Promise<string> {
    const digest = createHash('sha256')
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    createReadStream(file)
      .on('data', (chunk) => digest.update(chunk))
      .on('error', reject)
      .on('end', () => resolve())
    await promise
    return digest.digest('hex')
  }

  async store(file: string, meta: FileMeta, move = false): Promise<GenFile> {
    const id = randomUUID()
    // The tree can disappear under a long roster scan on a busy box.
    await mkdir(this.#dir, { recursive: true })
    const dest = path.join(this.#dir, `${id}${path.extname(meta.name)}`)
    const info = await stat(file)
    const sha256 = await this.hash(file)
    if (move) {
      try {
        await rename(file, dest)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
        // /tmp is tmpfs in production; a rename across mounts is not allowed.
        await copyFile(file, dest, constants.COPYFILE_FICLONE)
        await rm(file, { force: true })
      }
    } else await copyFile(file, dest, constants.COPYFILE_FICLONE)
    this.#db.raw
      .prepare('INSERT INTO gen_files (id, path, name, mime, bytes, sha256, item_id, draft_id, order_id, pet_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, dest, meta.name, meta.mime, info.size, sha256, meta.itemId ?? null, meta.draftId ?? null, meta.orderId ?? null, meta.petId ?? null, Date.now())
    return this.file(id) as GenFile
  }

  async storeCopy(source: string, meta: FileMeta): Promise<GenFile> {
    return this.store(source, meta)
  }

  async storeBytes(bytes: Buffer, meta: FileMeta): Promise<GenFile> {
    const tmp = path.join(os.tmpdir(), `mint-${randomUUID()}`)
    await writeFile(tmp, bytes)
    try {
      return await this.store(tmp, meta, false)
    } finally {
      await rm(tmp, { force: true })
    }
  }

  /** Short-lived bytes that already live on our filesystem land here. */
  async #storeBuffer(bytes: Buffer, meta: FileMeta): Promise<GenFile> {
    const tmp = path.join(this.#dir, `.buf-${randomUUID()}`)
    await writeFile(tmp, bytes)
    try {
      return await this.store(tmp, meta, true)
    } finally {
      await rm(tmp, { force: true })
    }
  }

  /**
   * Runs `make` once per distinct (source bytes, tool version, arguments, name)
   * tuple; another size or frame time is another entry. Concurrent generators
   * race on the same destination, so the write lands through a rename.
   */
  async #derived(tool: 'ffmpeg' | 'ffprobe', sourceSha: string, name: string, args: readonly string[], make: (dest: string) => Promise<void>): Promise<Buffer> {
    const version = tool === 'ffprobe' ? this.#ffprobeVersion : this.#ffmpegVersion
    const key = createHash('sha256').update([sourceSha, version, name, ...args].join('\0')).digest('hex')
    const prefix = sourceSha.slice(0, 16)
    const dest = path.join(this.#cache, `${prefix}-${key}-${name}`)
    for (let attempt = 0; ; attempt += 1) {
      // A concurrent forget or prune can unlink a hit between check and read;
      // build it again once rather than failing the caller.
      const hit = existsSync(dest) ? await readFile(dest).catch(() => undefined) : undefined
      if (hit !== undefined) return hit
      const ext = path.extname(name)
      const temp = path.join(this.#cache, `${prefix}-${key}-${name.slice(0, -ext.length)}-${randomUUID()}${ext}`)
      try {
        await make(temp)
        const bytes = await readFile(temp)
        await rename(temp, dest).catch(async () => rm(temp, { force: true }))
        await this.#prune()
        return bytes
      } catch (error) {
        await rm(temp, { force: true })
        if (attempt >= 1) throw error
      }
    }
  }

  /** Oldest entries go first; a cache larger than its cap keeps 80% of it. */
  async #prune(): Promise<void> {
    this.#writes += 1
    if (this.#writes % 32 !== 0) return
    const entries = await readdir(this.#cache).catch(() => [] as string[])
    let total = 0
    const files: { path: string; at: number; bytes: number }[] = []
    for (const entry of entries) {
      const file = path.join(this.#cache, entry)
      const info = await stat(file).catch(() => undefined)
      if (info?.isFile() !== true) continue
      total += info.size
      files.push({ path: file, at: info.mtimeMs, bytes: info.size })
    }
    if (total <= this.#cacheBytes) return
    files.sort((left, right) => left.at - right.at)
    for (const file of files) {
      if (total <= this.#cacheBytes * 0.8) break
      await rm(file.path, { force: true })
      total -= file.bytes
    }
  }

  /** Derived files of a forgotten source would only cost space now. */
  async #dropCache(sourceSha: string): Promise<void> {
    const prefix = `${sourceSha.slice(0, 16)}-`
    const entries = await readdir(this.#cache).catch(() => [] as string[])
    for (const entry of entries) if (entry.startsWith(prefix)) await rm(path.join(this.#cache, entry), { force: true })
  }

  /** 384px webp for list cards; official portraits carry no draft mark. */
  async smallImage(source: GenFile, name: string): Promise<GenFile> {
    const args = ['scale=384:-1', 'libwebp', '82']
    const bytes = await this.#derived('ffmpeg', source.sha256, name, args, (dest) =>
      run(this.#ffmpeg, ['-y', '-i', source.path, '-vf', args[0]!, '-frames:v', '1', '-c:v', args[1]!, '-quality', args[2]!, dest], { timeout: 60_000 }).then(() => undefined),
    )
    return this.#storeBuffer(bytes, { name, mime: 'image/webp' })
  }

  /** First frame as a poster, reused for every source with the same bytes. */
  async poster(video: string, sha: string, name: string): Promise<GenFile> {
    const args = ['at=0.05', 'scale=512:-2']
    const bytes = await this.#derived('ffmpeg', sha, name, args, (dest) => this.frame(video, 0.05, dest))
    return this.#storeBuffer(bytes, { name, mime: 'image/jpeg' })
  }

  #font(): string[] {
    return [`fontfile=${FONT_CANDIDATES.find((candidate) => existsSync(candidate))}`]
  }

  #watermark(): string {
    return [
      ...this.#font(),
      "text='草稿':fontcolor=white@0.9:fontsize=30",
      'box=1:boxcolor=black@0.4:boxborderw=10',
      'x=w-tw-24:y=h-th-24',
    ].join(':')
  }

  /** Drops a stored file and its row; the caller already gave up on it. */
  async forget(row: GenFile): Promise<void> {
    await rm(row.path, { force: true })
    if (this.#db.open) this.#db.raw.prepare('DELETE FROM gen_files WHERE id = ?').run(row.id)
    await this.#dropCache(row.sha256)
  }

  /** For synchronous teardown: the row and the file go now. */
  forgetNow(row: GenFile): void {
    this.#db.raw.prepare('DELETE FROM gen_files WHERE id = ?').run(row.id)
    rmSync(row.path, { force: true })
  }

  /** Clean image plus a watermarked draft copy; the clean file is its own poster. */
  async storeImage(bytes: Buffer, meta: FileMeta): Promise<{ clean: GenFile; preview: GenFile }> {
    const clean = await this.storeBytes(bytes, meta)
    const previewPath = path.join(this.#dir, `${randomUUID()}.png`)
    try {
      await run(this.#ffmpeg, ['-y', '-i', clean.path, '-vf', `scale='min(1024,iw)':-1,drawtext=${this.#watermark()}`, '-frames:v', '1', previewPath], { timeout: 60_000 })
      const preview = await this.store(previewPath, { ...meta, name: `${path.parse(meta.name).name}-preview.png` }, true)
      return { clean, preview }
    } catch (error) {
      await this.forget(clean)
      throw error
    } finally {
      await rm(previewPath, { force: true })
    }
  }

  /** One owner photo: decoded, oriented and shrunk to a 1280px JPEG. */
  async storePhoto(source: string, orderId: string): Promise<GenFile> {
    const tmp = path.join(os.tmpdir(), `mint-photo-${randomUUID()}.jpg`)
    try {
      await run(this.#ffmpeg, ['-y', '-i', source, '-vf', "scale='min(1280,iw)':-2", '-frames:v', '1', '-q:v', '3', tmp], { timeout: 60_000 })
      return await this.store(tmp, { name: 'photo.jpg', mime: 'image/jpeg', orderId })
    } finally {
      await rm(tmp, { force: true })
    }
  }

  /** A box cut out of an image, in fractions of its size. */
  async cropImage(source: GenFile, meta: FileMeta, box: { x: number; y: number; width: number; height: number }): Promise<GenFile> {
    const dest = path.join(this.#dir, `${randomUUID()}.png`)
    try {
      await run(this.#ffmpeg, ['-y', '-i', source.path, '-vf', `crop=iw*${box.width}:ih*${box.height}:iw*${box.x}:ih*${box.y}`, '-frames:v', '1', dest], { timeout: 60_000 })
      return await this.store(dest, meta, true)
    } finally {
      await rm(dest, { force: true })
    }
  }

  /**
   * Two web sizes from a stored master and from its watermarked preview. The
   * 2048 master is for video references, not for browsers.
   */
  async deriveImage(clean: GenFile, preview: GenFile, meta: FileMeta): Promise<{ detail: GenFile; small: GenFile; previewSmall: GenFile }> {
    const render = async (source: string, width: number, name: string, watermark: boolean): Promise<GenFile> => {
      const dest = path.join(this.#dir, `${randomUUID()}.webp`)
      const filters = `scale=${width}:-1${watermark ? `,drawtext=${this.#watermark()}` : ''}`
      try {
        await run(this.#ffmpeg, ['-y', '-i', source, '-vf', filters, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '82', dest], { timeout: 60_000 })
        return await this.store(dest, { ...meta, name, mime: 'image/webp' }, true)
      } finally {
        await rm(dest, { force: true })
      }
    }
    const base = path.parse(meta.name).name
    const detail = await render(clean.path, 1024, `${base}-1024.webp`, false)
    try {
      const small = await render(clean.path, 384, `${base}-384.webp`, false)
      try {
        const previewSmall = await render(preview.path, 384, `${base}-384-preview.webp`, false)
        return { detail, small, previewSmall }
      } catch (error) {
        await this.forget(small)
        throw error
      }
    } catch (error) {
      await this.forget(detail)
      throw error
    }
  }

  /**
   * Moves the clean clip in, then renders a watermarked preview and a cover.
   * Re-encoding is required: drawtext cannot stream-copy. Both copies are
   * silent, whatever track the model returned.
   */
  async storeVideo(cleanSource: string, meta: FileMeta): Promise<{ clean: GenFile; preview: GenFile; cover: GenFile }> {
    const clean = await this.store(cleanSource, meta, true)
    const previewPath = path.join(this.#dir, `${randomUUID()}.mp4`)
    const draw = [
      ...this.#font(),
      "text='草稿':fontcolor=white@0.9:fontsize=30",
      'box=1:boxcolor=black@0.4:boxborderw=10',
      'x=w-tw-24:y=h-th-24',
    ].join(':')
    let preview: GenFile | undefined
    try {
      await run(
        this.#ffmpeg,
        ['-y', '-i', clean.path, '-vf', `drawtext=${draw}`, '-c:v', 'libx264', '-crf', '20', '-preset', 'veryfast', '-an', previewPath],
        { timeout: 120_000 },
      )
      preview = await this.store(previewPath, { ...meta, name: `${path.parse(meta.name).name}-preview.mp4` }, true)
      const coverPath = path.join(this.#dir, `${randomUUID()}.jpg`)
      await this.frame(clean.path, 0.05, coverPath)
      const cover = await this.store(coverPath, { ...meta, name: `${path.parse(meta.name).name}-cover.jpg`, mime: 'image/jpeg' }, true)
      return { clean, preview, cover }
    } catch (error) {
      // A half-stored clip would leak rows nobody points at.
      if (preview) await this.forget(preview)
      await this.forget(clean)
      throw error
    } finally {
      await rm(previewPath, { force: true })
    }
  }

  /** One JPEG frame at `at` seconds, scaled for the vision budget. */
  async frame(video: string, at: number, dest: string): Promise<void> {
    await run(this.#ffmpeg, ['-y', '-ss', at.toFixed(2), '-i', video, '-frames:v', '1', '-vf', 'scale=512:-2', dest], { timeout: 60_000 })
    if (!existsSync(dest)) {
      // Seeking past the last frame writes nothing on some ffmpeg builds.
      await run(this.#ffmpeg, ['-y', '-ss', '0', '-i', video, '-frames:v', '1', '-vf', 'scale=512:-2', dest], { timeout: 60_000 })
    }
  }

  async durationOf(video: string, sha?: string): Promise<number> {
    const probe = async (): Promise<number> => {
      const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', video], { timeout: 20_000 })
      const value = Number(stdout.trim())
      return Number.isFinite(value) && value > 0 ? value : 1
    }
    if (sha === undefined) return probe()
    const bytes = await this.#derived('ffprobe', sha, 'seconds', ['format=duration'], async (dest) => writeFile(dest, String(await probe())))
    return Number(bytes)
  }

  /** Share of strongly red pixels per frame, as a mouth hint for the judge. */
  async redShares(frames: Buffer[]): Promise<number[]> {
    const shares: number[] = []
    for (const frame of frames) {
      const tmp = path.join(os.tmpdir(), `mint-red-${randomUUID()}.jpg`)
      try {
        await writeFile(tmp, frame, { mode: 0o600 })
        const { stdout } = await run(this.#ffmpeg, ['-v', 'error', '-i', tmp, '-vf', 'scale=128:-2', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { timeout: 20_000, encoding: 'buffer' })
        let red = 0
        for (let index = 0; index + 2 < stdout.length; index += 3) {
          const r = stdout[index]!
          if (r > 90 && r > stdout[index + 1]! + 35 && r > stdout[index + 2]! + 35) red += 1
        }
        shares.push(Math.round((red / (stdout.length / 3)) * 10_000) / 100)
      } finally {
        await rm(tmp, { force: true })
      }
    }
    return shares
  }

  /** One numbered contact sheet so the judge sees the whole clip at once. */
  async contactSheet(frames: Buffer[]): Promise<Buffer> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mint-sheet-'))
    try {
      const inputs: string[] = []
      for (const [index, frame] of frames.entries()) {
        const file = path.join(dir, `${index}.jpg`)
        await writeFile(file, frame, { mode: 0o600 })
        inputs.push('-i', file)
      }
      const columns = 3
      // Cells are padded to one square so the layout can use a constant row pitch;
      // a hard-coded 100 once let the second row cover most of the first.
      const cell = 320
      const numbered = frames.map((_frame, index) => `[${index}:v]scale=${cell}:${cell}:force_original_aspect_ratio=decrease,pad=${cell}:${cell}:(ow-iw)/2:(oh-ih)/2:black,drawtext=${this.#font()[0]}:text='${index + 1}':fontcolor=yellow:fontsize=22:box=1:boxcolor=black@0.6:boxborderw=4[v${index}]`).join(';')
      const layout = frames.map((_frame, index) => `${(index % columns) * cell}_${Math.floor(index / columns) * cell}`).join('|')
      const stacked = frames.map((_frame, index) => `[v${index}]`).join('')
      const out = path.join(dir, 'sheet.jpg')
      await run(this.#ffmpeg, ['-y', ...inputs, '-filter_complex', `${numbered};${stacked}xstack=inputs=${frames.length}:layout=${layout}:fill=black`, '-frames:v', '1', out], { timeout: 60_000 })
      return await readFile(out)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  /** 3–4 stills across the clip; the caller reads and removes the temp dir. */
  async frames(video: string, durationSec: number): Promise<Buffer[]> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mint-frames-'))
    const duration = Math.min(durationSec, await this.durationOf(video).catch(() => durationSec))
    try {
      const picks = [0.04, 0.2, 0.38, 0.56, 0.74, 0.95].map((part) => Math.max(0, Math.min(duration - 0.01, duration * part)))
      const frames: Buffer[] = []
      for (const [index, at] of picks.entries()) {
        const dest = path.join(dir, `${index}.jpg`)
        await this.frame(video, at, dest)
        frames.push(await readFile(dest))
      }
      return frames
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  /** A watermarked preview or a cover, as opposed to the clean original. */
  isDraftPreview(file: GenFile): boolean {
    if (file.draft_id === null) return false
    const draft = this.#db.raw.prepare('SELECT files FROM mint_drafts WHERE id = ?').get(file.draft_id) as { files: string } | undefined
    if (!draft) return false
    const files = JSON.parse(draft.files) as { previewFileId?: string; coverFileId?: string; previewSmallFileId?: string }[]
    return files.some((entry) => entry.previewFileId === file.id || entry.coverFileId === file.id || entry.previewSmallFileId === file.id)
  }

  /** The owner's own photo of an order: stored with the order, never an item or draft file. */
  isOrderPhoto(file: GenFile): boolean {
    return file.order_id !== null && file.draft_id === null && file.item_id === null && file.name.startsWith('photo.')
  }

  byItem(itemId: string, name: string): GenFile | undefined {
    return this.#db.raw.prepare('SELECT * FROM gen_files WHERE item_id = ? AND name = ?').get(itemId, name) as unknown as GenFile | undefined
  }

  byDraft(draftId: string, name: string): GenFile | undefined {
    return this.#db.raw.prepare('SELECT * FROM gen_files WHERE draft_id = ? AND name = ?').get(draftId, name) as unknown as GenFile | undefined
  }

  byId(id: string): GenFile | undefined {
    return this.file(id)
  }

  /** Streams a ranged response for <video> seeking. */
  async send(request: FastifyRequest, reply: FastifyReply, row: GenFile, access: 'public' | 'private' | 'draft' = 'private'): Promise<FastifyReply> {
    const info = await stat(row.path).catch(() => undefined)
    if (!info?.isFile()) throw new HttpError(404, 'not_found', '文件不存在')
    const mime = MIME[path.extname(row.name).slice(1).toLowerCase()] ?? row.mime
    const prepared = prepareContent(request, reply, {
      size: info.size,
      mtimeMs: info.mtimeMs,
      sha256: row.sha256,
      cache: access === 'draft' ? 'private, no-cache' : access === 'public' ? 'public, no-cache' : 'private, no-cache',
      type: mime,
      name: row.name,
      inline: true,
    })
    if (prepared.status === 304 || prepared.status === 416) return reply.send()
    return reply.send(createReadStream(row.path, prepared.status === 206 ? { start: prepared.start, end: prepared.end } : undefined))
  }

  async read(row: GenFile): Promise<Buffer> {
    return readFile(row.path)
  }

  /** Opens for serving; the route streams and closes it. */
  async open(row: GenFile): Promise<FileHandle> {
    return open(row.path, 'r')
  }
}
