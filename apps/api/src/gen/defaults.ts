import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'

import type { Db } from '../db.js'
import type { Mint } from '../mint/service.js'
import { HttpError } from '../tasks.js'
import { insertItem, parseManifest, viewItem, type ItemView } from '../mint/items.js'
import { alphaNames, alphaPortrait, mediaUrl, safeMediaName, type AlphaNames } from '../mint/media.js'
import { viewPet } from '../mint/pets.js'
import { CHARACTER_STATES, normalizeActions, PLATFORM_EDITION, PLATFORM_PRICE, STARTER_CHARACTERS, type MintAction } from '../mint/constants.js'
import type { ItemRow, MintManifest } from '../mint/types.js'
import type { GenFile, MintMedia } from './media.js'

type Kind = 'character' | 'transform'

interface CatalogEntry {
  id: string
  name: string
  order: number
  pending: boolean
  clips: string[]
  edition?: number | null
  price?: number
}

interface Roster {
  labels: Record<string, string>
  entries: CatalogEntry[]
}

interface Transparency {
  /** Absolute source files for the transparent still. */
  portrait: { png: string; webp: string }
  /** `hevc` is the declared name; `hevcPath` exists once the Mac encode lands. */
  clips: Record<string, { webm: string; hevc?: string; hevcPath?: string }>
}

interface Material {
  kind: Kind
  id: string
  name: string
  animal: string
  portrait: string
  turnaround?: string
  clips: Record<string, string>
  transparent?: Transparency
  source: string
  pending: boolean
  order: number
  states: Record<string, string>
  actions: MintAction[]
  edition?: number | null
  price?: number
}

const ROSTER_KEY: Record<Kind, string> = { character: 'characters', transform: 'potions' }
export const UI_REQUIRED_FILES = ['mint-entry-character.mp4', 'mint-entry-character-poster.png', 'mint-entry-transform.mp4', 'mint-entry-transform-poster.png'] as const
const editionOf = (value: unknown): { edition?: number | null } =>
  value === null ? { edition: null } : typeof value === 'number' && Number.isInteger(value) && value > 0 ? { edition: value } : {}
const dirsOf = (root: string): string[] => {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

function readRoster(root: string, kind: Kind): Roster {
  const empty: Roster = { labels: {}, entries: [] }
  try {
    const parsed = JSON.parse(readFileSync(path.join(root, 'index.json'), 'utf8')) as Record<string, unknown>
    const rows = parsed[ROSTER_KEY[kind]]
    const labels = (parsed.states !== null && typeof parsed.states === 'object' ? parsed.states : {}) as Record<string, string>
    const entries = (Array.isArray(rows) ? rows : [])
      .filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object' && typeof entry.id === 'string')
      .map((entry, fallback) => ({
        id: entry.id as string,
        name: typeof entry.name === 'string' ? entry.name : (entry.id as string),
        order: typeof entry.order === 'number' ? entry.order : fallback,
        pending: entry.pending === true,
        clips: Array.isArray(entry.clips) ? entry.clips.filter((key): key is string => typeof key === 'string') : [],
        ...editionOf(entry.edition),
        ...(typeof entry.price === 'number' ? { price: entry.price } : {}),
      }))
    return { labels, entries }
  } catch {
    return empty
  }
}

/**
 * Platform characters and potions live outside the repo. Boot registers new
 * roster material and retires rows the roster no longer lists; still-present
 * rows are left alone so clips and pets stay stable. The roster also carries
 * the shop price and edition size, so neither is hard-coded per item.
 */
export class Defaults {
  readonly #db: Db
  readonly #media: MintMedia
  readonly #dirs: Record<Kind, string>
  /** Precomputed by the caller when it knows the material bytes; otherwise hashed on scan. */
  readonly #signature?: string
  #done?: Promise<void>

  constructor(db: Db, media: MintMedia, dirs: { characters: string; potions: string }, signature?: string) {
    this.#db = db
    this.#media = media
    this.#dirs = { character: dirs.characters, transform: dirs.potions }
    this.#signature = signature
  }

  /** One real regular file inside the material dir; symlinks are followed only if they land inside. */
  #file(dir: string, realDir: string, name: string): string | undefined {
    if (safeMediaName(name) !== name) return undefined
    const file = path.join(dir, name)
    try {
      const info = lstatSync(file)
      const real = realpathSync(file)
      if (!real.startsWith(`${realDir}${path.sep}`)) return undefined
      if (!statSync(real).isFile()) return undefined
      return info.isSymbolicLink() ? real : file
    } catch {
      return undefined
    }
  }
  /** Transparent renditions, limited to state keys the manifest already has. */
  #transparent(dir: string, realDir: string, manifest: Record<string, unknown>, keys: string[]): Transparency | undefined {
    const portrait = alphaPortrait(manifest)
    const png = portrait ? this.#file(dir, realDir, portrait.png) : undefined
    const webp = portrait ? this.#file(dir, realDir, portrait.webp) : undefined
    const declared = alphaNames(manifest)
    const clips: Transparency['clips'] = {}
    for (const [key, entry] of Object.entries(declared ?? {})) {
      if (!keys.includes(key) || !entry.webm) continue
      const webm = this.#file(dir, realDir, entry.webm)
      if (!webm) continue
      const hevc = entry.hevc && safeMediaName(entry.hevc) === entry.hevc && entry.hevc.endsWith('.mov') ? entry.hevc : undefined
      clips[key] = { webm, ...(hevc ? { hevc, hevcPath: this.#file(dir, realDir, hevc) } : {}) }
    }
    if (!png || !webp) return Object.keys(clips).length === 0 ? undefined : { portrait: { png: '', webp: '' }, clips }
    return { portrait: { png, webp }, clips }
  }

  #material(kind: Kind, dir: string, entry: CatalogEntry | undefined, labels: Record<string, string>): Material | undefined {
    try {
      const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown>
      const id = typeof manifest.id === 'string' ? manifest.id : path.basename(dir)
      // Lowercase only, and never a shape that collides with minted ZING ids.
      if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id) || id.startsWith('zing-')) return undefined
      if (id !== path.basename(dir)) return undefined
      const realDir = realpathSync(dir)
      const portraitName = typeof manifest.portrait === 'string' ? manifest.portrait : 'portrait.png'
      const portrait = this.#file(dir, realDir, portraitName)
      if (!portrait) return undefined
      const turnaroundName = typeof manifest.turnaround === 'string' ? manifest.turnaround : undefined
      const turnaround = turnaroundName ? this.#file(dir, realDir, turnaroundName) : undefined
      const clips: Record<string, string> = {}
      const rawClips = manifest.clips !== null && typeof manifest.clips === 'object' ? (manifest.clips as Record<string, unknown>) : {}
      for (const [state, name] of Object.entries(rawClips)) {
        if (safeMediaName(state) !== state) continue
        const file = typeof name === 'string' ? this.#file(dir, realDir, name) : undefined
        if (file) clips[state] = file
      }
      const states: Record<string, string> = { ...labels }
      let actions: MintAction[] = []
      if (kind === 'transform') {
        // One potion, one action; the single clip key doubles as its state.
        const keys = Object.keys(clips)
        const normalized = normalizeActions(manifest.actions)
        if (normalized.error || normalized.actions.length !== 1 || keys.length !== 1) return undefined
        actions = normalized.actions
        states[keys[0]!] = actions[0]!.name
      }
      const signature = manifest.signature !== null && typeof manifest.signature === 'object' ? (manifest.signature as Record<string, unknown>) : undefined
      if (kind === 'character' && clips.signature && typeof signature?.name === 'string' && signature.name.trim() !== '') states.signature = signature.name.trim()
      if (kind === 'character' && Object.keys(clips).length === 0 && entry?.clips.length) return undefined
      const transparent = this.#transparent(dir, realDir, manifest, Object.keys(clips))
      return {
        kind,
        id,
        name: typeof manifest.name === 'string' ? manifest.name : (entry?.name ?? id),
        animal: typeof manifest.animal === 'string' ? manifest.animal : '',
        portrait,
        ...(turnaround ? { turnaround } : {}),
        clips,
        ...(transparent ? { transparent } : {}),
        source: typeof manifest.source === 'string' ? manifest.source : '',
        pending: manifest.pending === true || entry?.pending === true,
        order: entry?.order ?? 999,
        states,
        actions,
        ...(entry?.edition === undefined ? {} : { edition: entry.edition }),
        ...(entry?.price === undefined ? {} : { price: entry.price }),
      }
    } catch {
      return undefined
    }
  }

  #exists(id: string): boolean {
    return (this.#db.raw.prepare('SELECT 1 FROM item_definitions WHERE id = ?').get(id) as unknown) !== undefined
  }

  /**
   * First frame for a list card. Ships next to the clip when the material
   * author made one; otherwise the same ffmpeg pass the generator uses.
   */
  async #poster(dir: string, key: string, video: string, sha: string): Promise<{ id: string; name: string; sha256: string }> {
    const sidecar = path.join(dir, `${key}.jpg`)
    if (existsSync(sidecar) && statSync(sidecar).isFile()) return this.#media.storeCopy(sidecar, { name: `${key}.jpg`, mime: 'image/jpeg' })
    return this.#media.poster(video, sha, `${key}.jpg`)
  }

  async #register(material: Material): Promise<void> {
    const content: string[] = []
    const storedIds: string[] = []
    const portrait = await this.#media.storeCopy(material.portrait, { name: 'portrait.png', mime: 'image/png' })
    const portraitSmall = await this.#media.smallImage(portrait, 'portrait-384.webp')
    content.push(`${portrait.name}:${portrait.sha256}`, `${portraitSmall.name}:${portraitSmall.sha256}`)
    storedIds.push(portrait.id, portraitSmall.id)
    const alphaPortrait = material.transparent?.portrait.webp
      ? {
          png: await this.#media.storeCopy(material.transparent.portrait.png, { name: 'portrait-alpha.png', mime: 'image/png' }),
          webp: await this.#media.storeCopy(material.transparent.portrait.webp, { name: 'portrait-alpha.webp', mime: 'image/webp' }),
        }
      : undefined
    const alphaPortraitSmall = alphaPortrait ? await this.#media.smallImage(alphaPortrait.webp, 'portrait-alpha-384.webp') : undefined
    if (alphaPortrait && alphaPortraitSmall) {
      content.push(`${alphaPortrait.png.name}:${alphaPortrait.png.sha256}`, `${alphaPortrait.webp.name}:${alphaPortrait.webp.sha256}`, `${alphaPortraitSmall.name}:${alphaPortraitSmall.sha256}`)
      storedIds.push(alphaPortrait.png.id, alphaPortrait.webp.id, alphaPortraitSmall.id)
    }
    const turnaroundStored = material.turnaround ? await this.#media.storeCopy(material.turnaround, { name: 'turnaround.png', mime: 'image/png' }) : undefined
    if (turnaroundStored) {
      content.push(`turnaround.png:${turnaroundStored.sha256}`)
      storedIds.push(turnaroundStored.id)
    }
    const states: Record<string, { name: string; label?: string; fileId: string; url: string; poster: string }> = {}
    const alphaClips: Record<string, { webm: string; hevc?: string }> = {}
    const seconds: Record<string, number> = {}
    for (const [key, file] of Object.entries(material.clips)) {
      const stored = await this.#media.storeCopy(file, { name: `${key}.mp4`, mime: 'video/mp4' })
      seconds[key] = await this.#media.durationOf(file, stored.sha256).catch(() => CHARACTER_STATES.find((state) => state.key === key)?.durationSec ?? 4)
      const poster = await this.#poster(path.dirname(file), key, file, stored.sha256)
      content.push(`${stored.name}:${stored.sha256}`, `${poster.name}:${poster.sha256}`)
      storedIds.push(stored.id, poster.id)
      const transparent = material.transparent?.clips[key]
      const webm = transparent ? await this.#media.storeCopy(transparent.webm, { name: path.basename(transparent.webm), mime: 'video/webm' }) : undefined
      const hevc = transparent?.hevcPath ? await this.#media.storeCopy(transparent.hevcPath, { name: path.basename(transparent.hevcPath), mime: 'video/quicktime' }) : undefined
      if (webm) {
        content.push(`${webm.name}:${webm.sha256}`)
        storedIds.push(webm.id)
      }
      if (hevc) {
        content.push(`${hevc.name}:${hevc.sha256}`)
        storedIds.push(hevc.id)
      }
      if (webm && transparent) alphaClips[key] = { webm: webm.name, ...(hevc ? { hevc: hevc.name } : {}) }
      states[key] = {
        name: material.states[key] ?? key,
        ...(material.states[key] ? { label: material.states[key] } : {}),
        fileId: stored.id,
        url: `/api/mint/media/items/${material.id}/${key}.mp4`,
        poster: `/api/mint/media/items/${material.id}/${key}.jpg`,
      }
    }
    const manifest: MintManifest & { order: number; pending: boolean; states: Record<string, string> } = {
      name: material.name,
      description: material.source,
      attributes: material.kind === 'character' ? { animal: material.animal, platform: 'true' } : { platform: 'true' },
      actions: material.actions,
      styleVersion: 'default',
      model: null,
      aiGenerated: true,
      ...(material.kind === 'character' ? { taxDurations: [seconds.idle ?? CHARACTER_STATES[0].durationSec, seconds.working ?? CHARACTER_STATES[1].durationSec, seconds.signature ?? 4] } : {}),
      order: material.order,
      pending: material.pending,
      states: material.states,
      ...(material.transparent && Object.keys(alphaClips).length > 0
        ? {
            transparent: {
              ...(alphaPortrait && alphaPortraitSmall ? { portrait: { png: alphaPortrait.png.name, webp: alphaPortrait.webp.name } } : {}),
              clips: alphaClips,
            },
          }
        : {}),
    }
    insertItem(this.#db, {
      id: material.id,
      kind: material.kind,
      creatorId: 'platform',
      manifest,
      contentHash: createHash('sha256').update(content.sort().join('\n')).digest('hex'),
      embedding: null,
      clips: [{
        portrait: {
          name: 'portrait.png',
          sha256: portrait.sha256,
          fileId: portrait.id,
          url: `/api/mint/media/items/${material.id}/portrait.png`,
          smallUrl: `/api/mint/media/${portraitSmall.id}`,
        },
        ...(turnaroundStored ? { turnaround: { name: 'turnaround.png', sha256: turnaroundStored.sha256, fileId: turnaroundStored.id, url: `/api/mint/media/items/${material.id}/turnaround.png` } } : {}),
        states,
      }],
      showcasePet: null,
      at: Date.now(),
      editionSize: material.kind === 'character' && this.#starter(material.id) ? null : (material.edition === undefined ? PLATFORM_EDITION : material.edition),
      issued: 0,
    })
    this.#apply(material)
    if (material.kind === 'transform') {
      const key = Object.keys(states)[0]
      const state = key ? states[key] : undefined
      const action = material.actions[0]
      if (key && state && action) {
        this.#db.raw
          .prepare("INSERT INTO clip_reuse (id, character_id, transform_id, status, source, clips, created_at) VALUES (?, 'cat', ?, 'ready', 'showcase', ?, ?)")
          .run(randomUUID(), material.id, JSON.stringify([{ name: `${key}.mp4`, fileId: state.fileId, url: state.url, action: action.name, durationSec: action.durationSec }]), Date.now())
      }
    }
    for (const id of storedIds) this.#db.raw.prepare('UPDATE gen_files SET item_id = ? WHERE id = ?').run(material.id, id)
  }

  #starter(id: string): boolean {
    return (STARTER_CHARACTERS as readonly string[]).includes(id)
  }

  /** Restore roster editions on platform rows that older boots cleared, in one guarded transaction. Unlimited must also be set to `null` in the roster, or a later boot refills it. */
  #backfillEditions(): void {
    const work: { id: string; kind: Kind; edition: number }[] = []
    for (const kind of ['character', 'transform'] as const) {
      const rows = this.#db.raw
        .prepare("SELECT id, content_hash, issued FROM item_definitions WHERE creator_id = 'platform' AND kind = ? AND edition_size IS NULL")
        .all(kind) as { id: string; content_hash: string; issued: number }[]
      const entries = new Map(readRoster(this.#dirs[kind], kind).entries.map((entry) => [entry.id, entry]))
      for (const row of rows) {
        const edition = entries.get(row.id)?.edition
        if (row.content_hash === '' || (kind === 'character' && this.#starter(row.id))) continue
        if (typeof edition === 'number' && Number.isInteger(edition) && edition > 0 && row.issued < edition) work.push({ id: row.id, kind, edition })
      }
    }
    if (work.length === 0) return
    this.#db.raw.exec('BEGIN IMMEDIATE')
    try {
      const update = this.#db.raw.prepare(
        `UPDATE item_definitions SET edition_size = ?
         WHERE id = ? AND kind = ? AND creator_id = 'platform' AND edition_size IS NULL AND issued < ? AND content_hash <> ''`,
      )
      for (const one of work) update.run(one.edition, one.id, one.kind, one.edition)
      this.#db.raw.exec('COMMIT')
    } catch (error) {
      this.#db.raw.exec('ROLLBACK')
      throw error
    }
  }

  /** Catalog fields win for price, pending and shop visibility; the edition is set on first insert only. */
  #apply(material: Material): void {
    const starter = material.kind === 'character' && this.#starter(material.id)
    const price = starter ? null : (material.price ?? PLATFORM_PRICE)
    const listed = starter || material.pending ? 0 : 1
    const row = this.#db.raw.prepare('SELECT manifest, status, creator_id FROM item_definitions WHERE id = ?').get(material.id) as
      | { manifest: string; status: string; creator_id: string }
      | undefined
    if (!row) return
    const manifest = JSON.parse(row.manifest) as MintManifest & { pending?: boolean; order?: number; states?: Record<string, string>; voice?: string; voiceName?: string }
    const oldName = manifest.name
    manifest.name = material.name
    manifest.pending = material.pending
    manifest.order = material.order
    manifest.states = material.states
    delete manifest.voice
    delete manifest.voiceName
    this.#db.raw
      .prepare(
        `UPDATE item_definitions SET operator_id = 'platform', manifest = ?,
           price = ?, listed = CASE WHEN status = 'frozen' THEN 0 ELSE ? END,
           status = CASE WHEN status = 'retired' THEN 'active' ELSE status END
         WHERE id = ?`,
      )
      .run(JSON.stringify(manifest), price, listed, material.id)
    // Renamed in the source: follow along for pets still wearing the old
    // default; pets the user named themselves are left alone.
    if (row.creator_id === 'platform' && material.kind === 'character' && typeof oldName === 'string' && oldName !== material.name) {
      this.#db.raw.prepare('UPDATE pets SET name = ? WHERE character_id = ? AND name = ?').run(material.name, material.id, oldName)
    }
  }

  /** Once per data dir; an absent directory is an empty roster. */
  ensure(): Promise<void> {
    this.#warnMissingUi()
    this.#done ??= this.#scan()
    return this.#done
  }

  #warnMissingUi(): void {
    for (const name of UI_REQUIRED_FILES) {
      const file = path.join(path.dirname(this.#dirs.character), 'ui', name)
      if (!existsSync(file)) console.warn(`[defaults] 缺界面素材 ${file}`)
    }
  }

  async #scan(): Promise<void> {
    // A DB built from these exact bytes (a test template) needs no second pass:
    // sizes and mtimes cover the material, the roster covers ids and prices.
    const signature = this.#signature ?? this.#signatureOf()
    const known = this.#db.raw.prepare("SELECT value FROM meta WHERE key = 'defaults_signature'").get() as { value: string } | undefined
    const rows = this.#db.raw.prepare("SELECT COUNT(*) AS n FROM item_definitions WHERE operator_id = 'platform'").get() as { n: number }
    const materials = dirsOf(this.#dirs.character).length + dirsOf(this.#dirs.transform).length
    if (known?.value === signature && rows.n >= materials) {
      // Same material, but rows of this DB may still carry an older shape.
      for (const kind of ['character', 'transform'] as const) await this.#repairAll(this.#dirs[kind], kind)
      this.#backfillEditions()
      return
    }
    for (const kind of ['character', 'transform'] as const) {
      const root = this.#dirs[kind]
      const roster = readRoster(root, kind)
      const entries = new Map(roster.entries.map((entry) => [entry.id, entry]))
      for (const name of dirsOf(root)) {
        const material = this.#material(kind, path.join(root, name), entries.get(name), roster.labels)
        if (material && !this.#exists(material.id)) await this.#register(material)
      }
      await this.#repairAll(root, kind)
      this.#retireMissing(kind, entries)
      for (const [id, entry] of entries) {
        const material = this.#material(kind, path.join(root, id), entry, roster.labels)
        if (!material || !this.#exists(id)) continue
        // The blind seed leaves an empty-content placeholder; the first real scan gives it an edition once.
        const row = this.#db.raw.prepare('SELECT content_hash, issued, clips FROM item_definitions WHERE id = ?').get(id) as { content_hash: string; issued: number; clips: string }
        if (row.content_hash === '' && row.issued === 0) {
          const edition = material.kind === 'character' && this.#starter(id) ? null : (material.edition === undefined ? PLATFORM_EDITION : material.edition)
          const hash = createHash('sha256').update(row.clips).digest('hex')
          this.#db.raw.prepare('UPDATE item_definitions SET edition_size = ?, content_hash = ? WHERE id = ?').run(edition, hash, id)
        }
        this.#apply(material)
      }
    }
    this.#backfillEditions()
    this.#db.raw.prepare("INSERT INTO meta (key, value) VALUES ('defaults_signature', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(signature)
  }

  #signatureOf(): string {
    const digest = createHash('sha256')
    for (const kind of ['character', 'transform'] as const) {
      const root = this.#dirs[kind]
      const walk = (dir: string, prefix: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const file = path.join(dir, entry.name)
          if (entry.isDirectory()) walk(file, `${prefix}${entry.name}/`)
          else {
            const info = statSync(file)
            digest.update(`${kind}:${prefix}${entry.name}:${info.size}:${info.mtimeMs}`)
          }
        }
      }
      try {
        walk(root, '')
      } catch {
        digest.update(`${kind}:missing`)
      }
    }
    return digest.digest('hex')
  }

  /** Store one declared extra file unless the same bytes are already attached. */
  async #ensureNamed(dir: string, realDir: string, name: string, mime: string, itemId: string, keep: Set<string>): Promise<{ fileId: string; url: string; replaced: boolean } | undefined> {
    const source = this.#file(dir, realDir, name)
    if (!source) return undefined
    keep.add(name)
    const digest = await this.#media.hash(source)
    const current = this.#media.byItem(itemId, name)
    if (current && current.sha256 === digest) return { fileId: current.id, url: `/api/mint/media/items/${itemId}/${name}`, replaced: false }
    const file = await this.#media.storeCopy(source, { name, mime, itemId })
    if (current) {
      this.#repoint(current.id, file.id)
      keep.add(current.id)
      if (!this.#referenced(current.id)) await this.#media.forget(current)
    }
    return { fileId: file.id, url: `/api/mint/media/items/${itemId}/${name}`, replaced: current !== undefined }
  }

  /**
   * Rows registered before the current clip shape have `[{name}]` and no
   * portrait id. Rewrite them to the portrait/states container, and let the
   * material manifest decide the state set: removed states and files go too.
   */
  async #repair(root: string, row: ItemRow): Promise<void> {
    const dir = path.join(root, row.id)
    let realDir: string
    try {
      realDir = realpathSync(dir)
    } catch {
      return
    }
    let source: Record<string, unknown> = {}
    let portraitName = 'portrait.png'
    let labels: Record<string, string> = {}
    let manifestFull: Record<string, unknown> = {}
    let alphaClips: AlphaNames | undefined
    let turnaroundName = ''
    let signatureName = ''
    try {
      const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown>
      manifestFull = manifest
      alphaClips = alphaNames(manifest)
      if (typeof manifest.portrait === 'string') portraitName = manifest.portrait
      if (typeof manifest.turnaround === 'string') turnaroundName = manifest.turnaround
      if (manifest.clips !== null && typeof manifest.clips === 'object') source = manifest.clips as Record<string, unknown>
      const signature = manifest.signature !== null && typeof manifest.signature === 'object' ? (manifest.signature as Record<string, unknown>) : undefined
      if (row.kind === 'character' && typeof signature?.name === 'string') signatureName = signature.name
      const actions = normalizeActions(manifest.actions)
      if (row.kind === 'character') {
        labels = readRoster(root, 'character').labels
        if (signatureName.trim() !== '') labels.signature = signatureName.trim()
      } else if (actions.actions[0]) {
        const key = Object.keys(source)[0]
        if (key) labels[key] = actions.actions[0].name
      }
    } catch {
      return
    }
    const clips = JSON.parse(row.clips) as Record<string, unknown>[]
    const container = clips[0] ?? {}
    const stored = (container.states !== null && typeof container.states === 'object' ? container.states : {}) as Record<string, Record<string, string>>
    const states: Record<string, { fileId: string; url: string; poster?: string; label?: string; alpha?: { webm: { fileId: string; url: string }; hevc?: { fileId?: string; url: string } } }> = {}
    const oldPosters = new Map<string, GenFile>()
    let changed = false
    for (const [key, name] of Object.entries(source)) {
      if (safeMediaName(key) !== key || typeof name !== 'string') continue
      const sourceFile = this.#file(dir, realDir, name)
      if (!sourceFile) continue
      const digest = await this.#media.hash(sourceFile)
      const existing = stored[key]
      const current = typeof existing?.fileId === 'string' ? this.#media.file(existing.fileId) : undefined
      if (current && existing && current.sha256 === digest) {
        const poster = typeof existing.poster === 'string' && this.#media.byItem(row.id, `${key}.jpg`) ? { poster: existing.poster } : {}
        states[key] = {
          fileId: current.id,
          url: existing.url ?? `/api/mint/media/items/${row.id}/${key}.mp4`,
          ...(labels[key] ? { label: labels[key] } : {}),
          ...poster,
        }
        continue
      }
      const oldPoster = this.#media.byItem(row.id, `${key}.jpg`)
      const file = await this.#media.storeCopy(sourceFile, { name: `${key}.mp4`, mime: 'video/mp4', itemId: row.id })
      if (current) {
        this.#repoint(current.id, file.id)
        if (!this.#referenced(current.id)) await this.#media.forget(current)
      }
      if (oldPoster) oldPosters.set(key, oldPoster)
      states[key] = { fileId: file.id, url: `/api/mint/media/items/${row.id}/${key}.mp4`, ...(labels[key] ? { label: labels[key] } : {}) }
      this.#staleReuse(row)
      changed = true
    }
    let portrait = typeof container.portrait === 'object' && container.portrait !== null ? (container.portrait as Record<string, string>) : undefined
    let portraitSmall = typeof portrait?.smallUrl === 'string' ? this.#media.file(portrait.smallUrl.split('/').pop()!) : undefined
    const portraitSource = this.#file(dir, realDir, portraitName)
    if (!portraitSource) return
    const portraitCurrent = typeof portrait?.fileId === 'string' ? this.#media.file(portrait.fileId) : undefined
    const portraitDigest = await this.#media.hash(portraitSource)
    if (!portraitCurrent || portraitCurrent.sha256 !== portraitDigest) {
      const file = await this.#media.storeCopy(portraitSource, { name: 'portrait.png', mime: 'image/png', itemId: row.id })
      if (portraitCurrent) {
        this.#repoint(portraitCurrent.id, file.id)
        if (!this.#referenced(portraitCurrent.id)) await this.#media.forget(portraitCurrent)
      }
      if (portraitSmall && !this.#referenced(portraitSmall.id)) await this.#media.forget(portraitSmall)
      portrait = { fileId: file.id, url: `/api/mint/media/items/${row.id}/portrait.png` }
      portraitSmall = undefined
      this.#staleReuse(row)
      changed = true
    }
    if (portrait) {
      if (!portraitSmall && typeof portrait.fileId === 'string') {
        const source = this.#media.file(portrait.fileId)
        if (source) {
          portraitSmall = await this.#media.smallImage(source, 'portrait-384.webp')
          this.#db.raw.prepare('UPDATE gen_files SET item_id = ? WHERE id = ?').run(row.id, portraitSmall.id)
        }
      }
      if (portraitSmall) portrait.smallUrl = `/api/mint/media/${portraitSmall.id}`
    }
    let turnaround = typeof container.turnaround === 'object' && container.turnaround !== null ? (container.turnaround as Record<string, string>) : undefined
    const turnSource = turnaroundName !== '' ? this.#file(dir, realDir, turnaroundName) : undefined
    if (turnSource) {
      const storedTurn = typeof turnaround?.fileId === 'string' ? this.#media.file(turnaround.fileId) : undefined
      if (!storedTurn || storedTurn.sha256 !== (await this.#media.hash(turnSource))) {
        const file = await this.#media.storeCopy(turnSource, { name: 'turnaround.png', mime: 'image/png', itemId: row.id })
        turnaround = { fileId: file.id, url: `/api/mint/media/items/${row.id}/turnaround.png` }
      }
    } else turnaround = undefined
    for (const [key, state] of Object.entries(states)) {
      if (typeof state.poster === 'string') continue
      const video = this.#media.file(state.fileId)
      if (!video) {
        const poster = oldPosters.get(key)
        if (poster && typeof stored[key]?.poster === 'string') state.poster = stored[key]!.poster
        continue
      }
      const poster = await this.#poster(dir, key, video.path, video.sha256)
      const oldPoster = oldPosters.get(key)
      if (oldPoster) {
        this.#repoint(oldPoster.id, poster.id)
        if (!this.#referenced(oldPoster.id)) await this.#media.forget(oldPoster)
      }
      this.#db.raw.prepare('UPDATE gen_files SET item_id = ? WHERE id = ?').run(row.id, poster.id)
      state.poster = `/api/mint/media/items/${row.id}/${key}.jpg`
    }
    const keep = new Set<string>(
      [portrait!.fileId, ...(portraitSmall ? [portraitSmall.id] : []), ...(turnaround?.fileId ? [turnaround.fileId] : []), ...Object.values(states).flatMap((state) => [state.fileId, ...(state.poster ? [state.poster.split('/').pop()!] : [])])].filter(
        (id): id is string => id !== undefined,
      ),
    )
    const alphaP = alphaPortrait(manifestFull)
    const nextTransparent: NonNullable<MintManifest['transparent']> = {}
    if (alphaP && portrait) {
      const png = await this.#ensureNamed(dir, realDir, alphaP.png, 'image/png', row.id, keep)
      const webp = await this.#ensureNamed(dir, realDir, alphaP.webp, 'image/webp', row.id, keep)
      if (png && webp) {
        const smallName = 'portrait-alpha-384.webp'
        keep.add(smallName)
        let small = this.#media.byItem(row.id, smallName)
        if (!small || webp.replaced) {
          const source = this.#media.file(webp.fileId)
          const fresh = source ? await this.#media.smallImage(source, smallName) : undefined
          if (fresh) {
            if (small && !this.#referenced(small.id)) await this.#media.forget(small)
            this.#db.raw.prepare('UPDATE gen_files SET item_id = ? WHERE id = ?').run(row.id, fresh.id)
            small = fresh
            changed = true
          }
        }
        if (small) {
          keep.add(small.id)
          nextTransparent.portrait = { png: alphaP.png, webp: alphaP.webp }
        }
        if (png.replaced || webp.replaced) changed = true
      }
    }
    nextTransparent.clips = {}
    for (const [key, entry] of Object.entries(alphaClips ?? {})) {
      if (!entry.webm || !states[key]) continue
      const webm = await this.#ensureNamed(dir, realDir, entry.webm, 'video/webm', row.id, keep)
      const hevc = entry.hevc ? await this.#ensureNamed(dir, realDir, entry.hevc, 'video/quicktime', row.id, keep) : undefined
      if (!webm) continue
      nextTransparent.clips[key] = { webm: entry.webm, ...(hevc ? { hevc: entry.hevc } : {}) }
      if (webm.replaced || hevc?.replaced) changed = true
    }
    if (Object.keys(nextTransparent.clips).length === 0) delete nextTransparent.clips
    for (const [key, state] of Object.entries(stored)) {
      if (states[key] || typeof state.fileId !== 'string') continue
      const file = this.#media.file(state.fileId)
      if (file && !this.#referenced(file.id)) await this.#media.forget(file)
      keep.delete(state.fileId)
      changed = true
      this.#staleReuse(row)
    }
    const owned = this.#db.raw.prepare('SELECT id, name, path FROM gen_files WHERE item_id = ?').all(row.id) as unknown as { id: string; name: string; path: string }[]
    for (const file of owned) {
      if (keep.has(file.id) || keep.has(file.name) || this.#referenced(file.id)) continue
      this.#db.raw.prepare('DELETE FROM gen_files WHERE id = ?').run(file.id)
      await rm(file.path, { force: true })
    }
    const manifest = JSON.parse(row.manifest) as MintManifest & { voice?: string; voiceName?: string }
    manifest.states = Object.fromEntries(Object.keys(states).map((key) => [key, labels[key] ?? manifest.states?.[key] ?? key]))
    if (Object.keys(nextTransparent).length === 0) {
      if (manifest.transparent !== undefined) {
        delete manifest.transparent
        changed = true
      }
    } else if (JSON.stringify(manifest.transparent) !== JSON.stringify(nextTransparent)) {
      manifest.transparent = nextTransparent
      changed = true
    }
    delete manifest.voice
    delete manifest.voiceName
    this.#db.raw
      .prepare('UPDATE item_definitions SET clips = ?, manifest = ?, version = version + ? WHERE id = ?')
      .run(JSON.stringify([{ portrait, ...(turnaround ? { turnaround } : {}), states }]), JSON.stringify(manifest), changed ? 1 : 0, row.id)
    if (row.kind === 'transform') this.#ensureSharedReuse(row, states, manifest)
  }

  /** Whether a job still points at this file in any of its columns. */
  #referenced(id: string): boolean {
    return this.#db.raw.prepare('SELECT 1 FROM gen_jobs WHERE ? IN (file_id, preview_file_id, cover_file_id, detail_file_id, small_file_id, preview_small_file_id, ref_file_id, portrait_file) LIMIT 1').get(id) !== undefined
  }

  /** Point every stored reference at a replaced file before the old row goes. */
  #repoint(oldId: string, newId: string): void {
    for (const table of ['pet_transforms', 'clip_reuse'] as const) {
      this.#db.raw.prepare(`UPDATE ${table} SET clips = REPLACE(clips, ?, ?) WHERE clips LIKE ?`).run(oldId, newId, `%${oldId}%`)
    }
    for (const column of ['file_id', 'preview_file_id', 'cover_file_id', 'detail_file_id', 'small_file_id', 'preview_small_file_id', 'ref_file_id', 'portrait_file']) {
      this.#db.raw.prepare(`UPDATE gen_jobs SET ${column} = ? WHERE ${column} = ?`).run(newId, oldId)
    }
  }

  #staleReuse(row: ItemRow): void {
    if (row.kind === 'transform') {
      this.#db.raw.prepare("UPDATE clip_reuse SET status = 'stale' WHERE transform_id = ? AND status IN ('ready', 'generating')").run(row.id)
    } else {
      this.#db.raw.prepare("UPDATE clip_reuse SET status = 'stale' WHERE character_id = ? AND status IN ('ready', 'generating')").run(row.id)
    }
  }

  /** Official clips live on the gray cat and serve every platform head. */
  #ensureSharedReuse(row: ItemRow, states: Record<string, { fileId: string; url: string }>, manifest: MintManifest): void {
    const key = Object.keys(states)[0]
    const state = key ? states[key] : undefined
    const action = manifest.actions[0]
    if (!key || !state || !action) return
    const last = this.#db.raw.prepare("SELECT status FROM clip_reuse WHERE character_id = 'cat' AND transform_id = ? ORDER BY created_at DESC LIMIT 1").get(row.id) as { status: string } | undefined
    // A revoked pair stays revoked; a stale clip (file changed) is replaced.
    if (last && last.status !== 'stale') return
    this.#db.raw
      .prepare("INSERT INTO clip_reuse (id, character_id, transform_id, status, source, clips, created_at) VALUES (?, 'cat', ?, 'ready', 'showcase', ?, ?)")
      .run(randomUUID(), row.id, JSON.stringify([{ name: `${key}.mp4`, fileId: state.fileId, url: state.url, action: action.name, durationSec: action.durationSec }]), Date.now())
  }

  /** Static entry animation from the sibling `ui` dir; names are checked. */
  uiFile(name: string): { bytes: Buffer; mime: string } | undefined {
    if (!/^[a-z0-9-]+\.(mp4|png)$/.test(name)) return undefined
    const file = path.join(path.dirname(this.#dirs.character), 'ui', name)
    try {
      return { bytes: readFileSync(file), mime: name.endsWith('.mp4') ? 'video/mp4' : 'image/png' }
    } catch {
      return undefined
    }
  }

  list(db: Db): ItemView[] {
    const rows = db.raw
      .prepare("SELECT * FROM item_definitions WHERE operator_id = 'platform' AND kind = 'character'")
      .all() as unknown as ItemRow[]
    return rows
      .map((row) => parseManifest(row))
      .map((manifest, index) => ({ manifest, index }))
      .filter((row) => row.manifest.pending !== true)
      .map((row) => viewItem(db, rows[row.index]!))
      .sort((left, right) => (left.manifest.order ?? 999) - (right.manifest.order ?? 999) || left.createdAt.localeCompare(right.createdAt))
  }

  /** A34 界面用的形状：不使用 item 视图，只暴露列表需要的东西。 */
  view(db: Db, userId: string | null): Record<string, unknown>[] {
    const rows = db.raw
      .prepare("SELECT * FROM item_definitions WHERE operator_id = 'platform' AND kind = 'character'")
      .all() as unknown as ItemRow[]
    return rows
      .map((row) => ({ row, manifest: parseManifest(row) }))
      .filter((one) => one.manifest.pending !== true)
      .sort((left, right) => (left.manifest.order ?? 999) - (right.manifest.order ?? 999))
      .map(({ row, manifest }) => {
        const clips = JSON.parse(row.clips) as { portrait?: Record<string, string>; states?: Record<string, { url?: string; poster?: string }> }[]
        const portrait = clips[0]?.portrait
        const states = clips[0]?.states ?? {}
        const alpha = alphaNames(manifest)
        const alphaP = alphaPortrait(manifest)
        return {
          id: row.id,
          name: manifest.name,
          animal: manifest.attributes.animal ?? '',
          source: manifest.description,
          portrait: alphaP ? mediaUrl('items', row.id, alphaP.webp) : (portrait?.url ?? `/api/mint/media/items/${row.id}/portrait.png`),
          ...(alphaP
            ? {
                portraitFallback: portrait?.url ?? `/api/mint/media/items/${row.id}/portrait.png`,
                portraitAlpha: { png: mediaUrl('items', row.id, alphaP.png), webp: mediaUrl('items', row.id, alphaP.webp) },
                transparentPortrait: true,
              }
            : {}),
          clips: Object.entries(states).map(([key, state]) => {
            const t = alpha?.[key]
            return {
              name: `${key}.mp4`,
              url: state.url ?? `/api/mint/media/items/${row.id}/${key}.mp4`,
              poster: state.poster ?? `/api/mint/media/items/${row.id}/${key}.jpg`,
              ...(t?.webm ? { alpha: { webm: mediaUrl('items', row.id, t.webm), ...(t.hevc ? { hevc: mediaUrl('items', row.id, t.hevc) } : {}) } } : {}),
              ...(manifest.states?.[key] ? { label: manifest.states[key] } : {}),
            }
          }),
          issued: row.issued,
          adopted: userId !== null && this.#adopted(db, userId, row.id),
        }
      })
  }

  #adopted(db: Db, userId: string, characterId: string): boolean {
    return db.raw.prepare('SELECT 1 FROM pets WHERE owner_id = ? AND character_id = ? LIMIT 1').get(userId, characterId) !== undefined
  }

  /** Adopt and return the A34 pet view. */
  adoptButton(mint: Mint, userId: string, characterId: string): Record<string, unknown> {
    const result = this.adopt(mint, userId, characterId)
    const petId = (result.pet as { id: string }).id
    return viewPet(mint.db, mint.db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(petId) as never)
  }

  adopt(mint: Mint, userId: string, characterId: string): Record<string, unknown> {
    const db = mint.db
    return mint.tx(() => {
      const item = db.raw.prepare('SELECT * FROM item_definitions WHERE id = ?').get(characterId) as ItemRow | undefined
      // Only a live, unlimited platform design can be adopted; a user-minted
      // character or a frozen pending row is not a default here.
      if (!item || item.kind !== 'character' || item.operator_id !== 'platform' || item.edition_size !== null || item.status !== 'active') {
        throw new HttpError(404, 'not_found', '默认角色不存在')
      }
      const manifest = JSON.parse(item.manifest) as MintManifest & { pending?: boolean }
      if (manifest.pending === true) throw new HttpError(404, 'not_found', '这个角色还没定，先不能领养')
      const existing = db.raw.prepare('SELECT id FROM pets WHERE owner_id = ? AND character_id = ?').get(userId, characterId) as
        | { id: string }
        | undefined
      if (existing) throw new HttpError(409, 'already_adopted', '这个角色你已经有一只了')
      const id = randomUUID()
      const at = mint.now()
      db.raw
        .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, paid_by, source, status, created_at) VALUES (?, ?, ?, ?, 'default', NULL, ?, 'active', ?)")
        .run(id, userId, characterId, manifest.name, characterId, at)
      db.raw.prepare('UPDATE item_definitions SET issued = issued + 1 WHERE id = ?').run(characterId)
      mint.ledger.append(at, { definitionId: characterId, petId: id, type: 'grant', to: userId })
      return { pet: { id, characterId, name: manifest.name } }
    })
  }

  async #repairAll(root: string, kind: Kind): Promise<void> {
    const rows = this.#db.raw
      .prepare("SELECT * FROM item_definitions WHERE operator_id = 'platform' AND kind = ?")
      .all(kind) as unknown as ItemRow[]
    for (const row of rows) await this.#repair(root, row)
  }

  /** A row the roster dropped leaves the shelf but keeps its pets. */
  #retireMissing(kind: Kind, entries: Map<string, CatalogEntry>): void {
    const rows = this.#db.raw
      .prepare("SELECT id, status FROM item_definitions WHERE operator_id = 'platform' AND kind = ?")
      .all(kind) as unknown as { id: string; status: string }[]
    for (const row of rows) {
      if (entries.has(row.id) || row.status === 'retired') continue
      this.#db.raw.prepare("UPDATE item_definitions SET status = 'retired', listed = 0, version = version + 1 WHERE id = ?").run(row.id)
    }
  }

  /** A34 界面用的形状：不使用 item 视图，只暴露列表和挑选需要的东西。 */
  starter(db: Db, userId: string | null): { available: boolean; picked: string | null; roles: Record<string, unknown>[] } {
    const rows = this.#db.raw
      .prepare("SELECT * FROM item_definitions WHERE operator_id = 'platform' AND kind = 'character' AND status = 'active'")
      .all() as unknown as ItemRow[]
    const byId = new Map(rows.map((row) => [row.id, row]))
    const roles = STARTER_CHARACTERS.flatMap((id) => {
      const row = byId.get(id)
      if (!row) return []
      const manifest = parseManifest(row)
      const clips = JSON.parse(row.clips) as { portrait?: Record<string, string>; states?: Record<string, { url?: string; poster?: string }> }[]
      const portrait = clips[0]?.portrait
      const states = clips[0]?.states ?? {}
      const alpha = alphaNames(manifest)
      const alphaP = alphaPortrait(manifest)
      return [{
        id: row.id,
        name: manifest.name,
        animal: manifest.attributes.animal ?? '',
        portrait: alphaP ? mediaUrl('items', row.id, alphaP.webp) : (portrait?.url ?? `/api/mint/media/items/${row.id}/portrait.png`),
        ...(alphaP
          ? {
              portraitFallback: portrait?.url ?? `/api/mint/media/items/${row.id}/portrait.png`,
              portraitAlpha: { png: mediaUrl('items', row.id, alphaP.png), webp: mediaUrl('items', row.id, alphaP.webp) },
              transparentPortrait: true,
            }
          : {}),
        clips: Object.entries(states).map(([key, state]) => {
          const t = alpha?.[key]
          return {
            name: `${key}.mp4`,
            url: state.url ?? `/api/mint/media/items/${row.id}/${key}.mp4`,
            poster: state.poster ?? `/api/mint/media/items/${row.id}/${key}.jpg`,
            ...(t?.webm ? { alpha: { webm: mediaUrl('items', row.id, t.webm), ...(t.hevc ? { hevc: mediaUrl('items', row.id, t.hevc) } : {}) } } : {}),
            ...(manifest.states?.[key] ? { label: manifest.states[key] } : {}),
          }
        }),
      }]
    })
    const owned = userId === null ? [] : this.#startersOf(db, userId)
    return {
      available: userId !== null && owned.length === 0 && roles.length > 0,
      picked: owned[0] ?? null,
      roles,
    }
  }

  #startersOf(db: Db, userId: string): string[] {
    const marks = STARTER_CHARACTERS.map(() => '?').join(', ')
    const rows = db.raw
      .prepare(`SELECT character_id FROM pets WHERE owner_id = ? AND character_id IN (${marks}) ORDER BY created_at`)
      .all(userId, ...STARTER_CHARACTERS) as unknown as { character_id: string }[]
    return rows.map((row) => row.character_id)
  }

  /** Pick the one free starter cat; a user keeps exactly one starter for life. */
  pick(mint: Mint, userId: string, characterId: string, onPicked?: (pet: { id: string; name: string }) => void): Record<string, unknown> {
    const db = mint.db
    if (!this.#starter(characterId)) throw new HttpError(400, 'invalid_input', '这只不是小花、小白、小灰')
    return mint.tx(() => {
      if (this.#startersOf(db, userId).length > 0) throw new HttpError(409, 'starter_taken', '小花、小白、小灰已经选过了')
      const item = db.raw.prepare('SELECT * FROM item_definitions WHERE id = ?').get(characterId) as ItemRow | undefined
      if (!item || item.kind !== 'character' || item.operator_id !== 'platform' || item.status !== 'active') {
        throw new HttpError(404, 'not_found', '这只猫现在选不了')
      }
      const manifest = parseManifest(item)
      const id = randomUUID()
      const at = mint.now()
      db.raw
        .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, paid_by, source, status, created_at) VALUES (?, ?, ?, ?, 'default', NULL, 'starter', 'active', ?)")
        .run(id, userId, characterId, manifest.name, at)
      db.raw.prepare('UPDATE item_definitions SET issued = issued + 1 WHERE id = ?').run(characterId)
      // The first chat greeting reads the agent name; use the cat's name while
      // it is still the filler default, but keep a name the user chose.
      db.updateAgent(userId, { activePetId: id, ...(db.agent(userId)?.name === '小助手' || db.agent(userId)?.name === '噜噜' ? { name: manifest.name } : {}) })
      onPicked?.({ id, name: manifest.name })
      mint.ledger.append(at, { definitionId: characterId, petId: id, type: 'grant', to: userId })
      return viewPet(db, db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(id) as never)
    })
  }
}
