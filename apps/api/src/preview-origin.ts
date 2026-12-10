import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * The app entries and the preview origin each one frames, from the list in
 * PREVIEW_ORIGINS_FILE (default: the committed example; up.sh points it at the
 * rendered copy). A preview lives on another origin so a published page cannot
 * reach this app's DOM or session. Entries marked public are ignored while the
 * box is local-only, matching the generated CSP.
 */
interface Source {
  parent: URL
  preview: string
  public?: boolean
}

interface Sources {
  parents: Source[]
  patterns: { suffix: string; preview: string }[]
}

const file = process.env.PREVIEW_ORIGINS_FILE ?? path.resolve(import.meta.dirname, '../../../deploy/preview-sources.json')
let cached: Sources | undefined

function load(): Sources {
  if (cached) return cached
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
    parents?: { parent?: unknown; preview?: unknown; public?: unknown }[]
    patterns?: { host?: unknown; preview?: unknown }[]
  }
  const parents = (parsed.parents ?? []).map((entry) => {
    if (typeof entry.parent !== 'string' || typeof entry.preview !== 'string') throw new Error(`预览来源条目不全：${JSON.stringify(entry)}`)
    const parent = new URL(entry.parent)
    const preview = new URL(entry.preview)
    if (parent.protocol !== preview.protocol) throw new Error(`预览来源协议不一致：${entry.parent} -> ${entry.preview}`)
    return { parent, preview: preview.origin, public: entry.public === true }
  })
  const patterns = (parsed.patterns ?? []).map((entry) => {
    if (typeof entry.host !== 'string' || !entry.host.startsWith('*.') || typeof entry.preview !== 'string') {
      throw new Error(`预览来源模式不合法：${JSON.stringify(entry)}`)
    }
    return { suffix: entry.host.slice(1), preview: new URL(entry.preview).origin }
  })
  cached = { parents, patterns }
  return cached
}

/**
 * Every declared app entry that is not itself a preview origin; the default
 * Origin whitelist for CSRF and WebSocket upgrades (previews stay out).
 */
export function appEntryOrigins(): string[] {
  const sources = load()
  const previews = new Set(sources.parents.map((source) => source.preview))
  return [...new Set(sources.parents.map((source) => source.parent.origin).filter((origin) => !previews.has(origin)))]
}

/** Preview origin for an app request; undefined when the app entry is unknown. */
export function previewOrigin(
  proto: string,
  host: string,
  sources = load(),
  publicEnabled = process.env.PUBLIC_ENABLED !== '0',
): string | undefined {
  const scheme = proto === 'https' ? 'https:' : 'http:'
  let here: URL
  try {
    here = new URL(`${scheme}//${host.toLowerCase().replace(/\.(?=:\d+$|$)/, '')}`)
  } catch {
    return undefined
  }
  const name = here.hostname
  const usable = publicEnabled ? sources.parents : sources.parents.filter((source) => source.public !== true)
  const hit = usable.find((source) => source.parent.origin === here.origin)
  if (hit) return hit.preview
  if (!publicEnabled) return undefined
  const pattern = sources.patterns.find((source) => name.endsWith(source.suffix) && name !== source.suffix.slice(1))
  return pattern?.preview
}
