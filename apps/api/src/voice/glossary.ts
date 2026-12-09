import { pinyin } from 'pinyin-pro'

/** Product names every install should spell right; personal words join them. */
const BUILT_IN = ['噜噜']
const MAX_LINES = 200
const MAX_CHARS = 2_000
const MAX_VARIANTS = 8
const MAX_WORD = 20
const MAX_CANDIDATES = 8
/** Mouths that swap these sound close enough to ask the model about. */
const LIQUID: Record<string, true> = { l: true, n: true, r: true }

export interface GlossaryEntry {
  word: string
  /** Spellings the ASR is likely to produce instead. */
  variants: string[]
}

export interface GlossaryCandidate {
  heard: string
  word: string
}

/**
 * One word per line; `噜噜 = 路路 露露` lists the spellings to catch. Built-in
 * names are merged in so every install has the product words.
 */
export function parseGlossary(personal: string): GlossaryEntry[] {
  const entries = new Map<string, Set<string>>()
  for (const line of personal.slice(0, MAX_CHARS).split(/\r?\n/).slice(0, MAX_LINES)) {
    const [head = '', tail = ''] = line.split('=', 2)
    const word = head.trim().slice(0, MAX_WORD)
    if (word === '' || word.startsWith('#')) continue
    const variants = entries.get(word) ?? new Set<string>()
    for (const variant of tail.split(/[\s,，、/]+/)) {
      const clean = variant.trim().slice(0, MAX_WORD)
      if (clean !== '' && clean !== word) variants.add(clean)
      if (variants.size >= MAX_VARIANTS) break
    }
    entries.set(word, variants)
  }
  for (const word of BUILT_IN) if (!entries.has(word)) entries.set(word, new Set())
  return [...entries].map(([word, variants]) => ({ word, variants: [...variants] }))
}

function chars(text: string): string[] {
  return [...text]
}

function isHan(word: string): boolean {
  return /^\p{Script=Han}+$/u.test(word)
}

function syllables(text: string): string[] {
  return pinyin(text, { toneType: 'none', type: 'array', nonZh: 'consecutive' })
}

function initial(syllable: string): string {
  return /^[^aeiou]+/.exec(syllable)?.[0] ?? ''
}

function same(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((part, index) => part === right[index])
}

function repeated(word: string): boolean {
  const all = chars(word)
  return all.length >= 2 && all.every((part) => part === all[0])
}

/** One syllable pair that a speaker could plausibly confuse. */
function alike(a: string, b: string, word: string): boolean {
  if (a === b) return true
  const left = initial(a)
  const right = initial(b)
  if (left === '' || right === '') return false
  const finalSame = a.slice(left.length) === b.slice(right.length)
  return finalSame && (left === right || (repeated(word) && LIQUID[left] === true && LIQUID[right] === true))
}

function near(sound: string[], want: string[], word: string): boolean {
  if (sound.length !== want.length || want.length < 2) return false
  const misses: number[] = []
  for (let index = 0; index < want.length; index += 1) {
    if (sound[index] === want[index]) continue
    misses.push(index)
  }
  if (misses.length === 0) return false
  if (!misses.every((index) => alike(sound[index]!, want[index]!, word))) return false
  return repeated(word) || misses.length === 1
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** ASCII edges get a word boundary that also works next to Chinese characters. */
function replaceToken(text: string, from: string, to: string): string {
  const prefix = /^[A-Za-z0-9_]/.test(from) ? '(?<![A-Za-z0-9_])' : ''
  const suffix = /[A-Za-z0-9_]$/.test(from) ? '(?![A-Za-z0-9_])' : ''
  const flags = /[A-Za-z]/.test(from) ? 'gi' : 'g'
  return text.replace(new RegExp(`${prefix}${escape(from)}${suffix}`, flags), () => to)
}

/**
 * Layer one: rewrite listed spellings and three-character exact homophones.
 * Two-character homophones go to the model as candidates; a one-character
 * word is too common to match by sound alone.
 */
export function scanGlossary(text: string, entries: GlossaryEntry[]): { text: string; candidates: GlossaryCandidate[] } {
  const ordered = [...entries].sort((left, right) => chars(right.word).length - chars(left.word).length)
  let out = text
  for (const entry of ordered) {
    for (const variant of entry.variants) out = replaceToken(out, variant, entry.word)
  }

  const taken = new Array<boolean>(chars(out).length).fill(false)
  const marked = chars(out)
  const candidates: GlossaryCandidate[] = []
  for (const entry of ordered) {
    if (!isHan(entry.word) || chars(entry.word).length < 2) continue
    const want = syllables(entry.word)
    if (want.length !== chars(entry.word).length) continue
    for (const run of out.matchAll(/\p{Script=Han}+/gu)) {
      const runAt = [...out.slice(0, run.index ?? 0)].length
      const piece = chars(run[0])
      for (let at = 0; at + want.length <= piece.length; at += 1) {
        const heard = piece.slice(at, at + want.length).join('')
        if (heard === entry.word) continue
        if (!taken.slice(runAt + at, runAt + at + want.length).every((flag) => !flag)) continue
        const sound = syllables(heard)
        if (sound.length !== want.length) continue
        if (same(sound, want)) {
          if (want.length >= 3) {
            marked.splice(runAt + at, want.length, ...chars(entry.word))
            taken.splice(runAt + at, want.length, ...new Array<boolean>(want.length).fill(true))
          } else if (candidates.length < MAX_CANDIDATES && !candidates.some((item) => item.heard === heard)) {
            candidates.push({ heard, word: entry.word })
          }
        } else if (near(sound, want, entry.word) && candidates.length < MAX_CANDIDATES && !candidates.some((item) => item.heard === heard)) {
          candidates.push({ heard, word: entry.word })
        }
      }
    }
  }
  return { text: marked.join(''), candidates }
}

/** Layer three: only what layer one could prove, so a good sentence is not rewritten twice. */
export function lockGlossary(text: string, entries: GlossaryEntry[]): string {
  let out = text
  for (const entry of [...entries].sort((left, right) => chars(right.word).length - chars(left.word).length)) {
    for (const variant of entry.variants) out = replaceToken(out, variant, entry.word)
    if (!isHan(entry.word) || chars(entry.word).length < 2) {
      if (!isHan(entry.word)) out = replaceToken(out, entry.word, entry.word)
      continue
    }
    if (chars(entry.word).length < 3) continue
    const want = syllables(entry.word)
    if (want.length !== chars(entry.word).length) continue
    out = out.replace(/\p{Script=Han}+/gu, (run) => {
      const piece = chars(run)
      const replaced: string[] = []
      for (let at = 0; at < piece.length;) {
        const heard = piece.slice(at, at + want.length).join('')
        if (heard !== entry.word && heard.length === want.length && same(syllables(heard), want)) {
          replaced.push(entry.word)
          at += want.length
        } else {
          replaced.push(piece[at]!)
          at += 1
        }
      }
      return replaced.join('')
    })
  }
  return out
}

/** The glossary block is user data, never part of the system rules. */
export function glossarySection(entries: GlossaryEntry[], candidates: GlossaryCandidate[]): string | undefined {
  if (entries.length === 0) return undefined
  const words = entries.map((entry) => (entry.variants.length > 0 ? { 写法: entry.word, 可能被听成: entry.variants } : { 写法: entry.word }))
  const data: Record<string, unknown> = { 词表: words }
  if (candidates.length > 0) data.疑似同音 = candidates
  return JSON.stringify(data, null, 0)
}
