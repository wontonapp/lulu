import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream, existsSync, rmSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import type { FastifyReply } from 'fastify'

import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'

const run = promisify(execFile)
const MIME: Record<string, string> = { mp4: 'video/mp4', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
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

  constructor(db: Db, dir: string, ffmpeg: string) {
    this.#db = db
    this.#dir = path.join(dir, 'media')
    this.#ffmpeg = ffmpeg
  }

  async init(): Promise<void> {
    await mkdir(this.#dir, { recursive: true, mode: 0o777 })
    try {
      await run(this.#ffmpeg, ['-version'], { timeout: 5_000 })
      await run('ffprobe', ['-version'], { timeout: 5_000 })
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
        await copyFile(file, dest)
        await rm(file, { force: true })
      }
    } else await copyFile(file, dest)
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

  /** 384px webp for list cards; official portraits carry no draft mark. */
  async smallImage(source: GenFile, name: string): Promise<GenFile> {
    const dest = path.join(this.#dir, `${randomUUID()}.webp`)
    try {
      await run(this.#ffmpeg, ['-y', '-i', source.path, '-vf', 'scale=384:-1', '-frames:v', '1', '-c:v', 'libwebp', '-quality', '82', dest], { timeout: 60_000 })
      return await this.store(dest, { name, mime: 'image/webp' }, true)
    } finally {
      await rm(dest, { force: true })
    }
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
    this.#db.raw.prepare('DELETE FROM gen_files WHERE id = ?').run(row.id)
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

  async durationOf(video: string): Promise<number> {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', video], { timeout: 20_000 })
    const value = Number(stdout.trim())
    return Number.isFinite(value) && value > 0 ? value : 1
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
  async send(request: { headers: { range?: string | string[] } }, reply: FastifyReply, row: GenFile): Promise<FastifyReply> {
    const info = await stat(row.path).catch(() => undefined)
    if (!info?.isFile()) throw new HttpError(404, 'not_found', '文件不存在')
    const rangeHeader = request.headers.range
    const mime = MIME[path.extname(row.name).slice(1).toLowerCase()] ?? row.mime
    reply.header('cache-control', 'private, max-age=3600').type(mime)
    const range = typeof rangeHeader === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(rangeHeader) : null
    if (range && range[1] === '' && range[2] === '') return reply.code(416).header('content-range', `bytes */${info.size}`).send()
    if (!range) {
      reply.header('content-length', info.size)
      return reply.send(createReadStream(row.path))
    }
    const [, from, to] = range
    let start = from ? Number(from) : 0
    let end = to ? Number(to) : info.size - 1
    if (!from && to) {
      start = Math.max(0, info.size - Number(to))
      end = info.size - 1
    }
    if (start > end || start >= info.size) {
      return reply.code(416).header('content-range', `bytes */${info.size}`).send()
    }
    end = Math.min(end, info.size - 1)
    return reply.code(206).header('content-range', `bytes ${start}-${end}/${info.size}`).header('content-length', end - start + 1).send(createReadStream(row.path, { start, end }))
  }

  async read(row: GenFile): Promise<Buffer> {
    return readFile(row.path)
  }

  /** Opens for serving; the route streams and closes it. */
  async open(row: GenFile): Promise<FileHandle> {
    return open(row.path, 'r')
  }
}
