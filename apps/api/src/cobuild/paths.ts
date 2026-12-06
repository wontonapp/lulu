const SEGMENT = /^[\w.@+()（）\- ]+$/

/** `docs/**`, `public/*.css` or an exact file? No leading slash, no `..`. */
export function normalizePathPattern(raw: string): string | null {
  let value = raw.trim().replace(/^\/+/, '')
  if (value.endsWith('/')) value = `${value.replace(/\/+$/, '')}/**`
  if (value === '' || value.includes('\\') || value.split('/').includes('..')) return null
  const parts = value.split('/')
  for (const [index, part] of parts.entries()) {
    if (part === '') return null
    if (part === '**') {
      if (index !== parts.length - 1) return null
      continue
    }
    if (part.includes('*')) {
      if (index !== parts.length - 1 || part.indexOf('*') !== part.lastIndexOf('*')) return null
      const [before = '', after = ''] = part.split('*')
      if (before !== '' && !SEGMENT.test(before)) return null
      if (after !== '' && !SEGMENT.test(after)) return null
      continue
    }
    if (!SEGMENT.test(part)) return null
  }
  return parts.join('/')
}

/** Normalize a card's paths; throws the bad entry so the caller can report it. */
export function normalizePatterns(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('paths 至少一条')
  const out: string[] = []
  for (const item of raw.slice(0, 40)) {
    if (typeof item !== 'string') throw new Error('paths 只能写字符串')
    const clean = normalizePathPattern(item)
    if (!clean) throw new Error(`paths 里「${item}」不对`)
    if (!out.includes(clean)) out.push(clean)
  }
  return out
}

function matchesOne(path: string, pattern: string): boolean {
  if (pattern.endsWith('/**')) return path === pattern.slice(0, -3) || path.startsWith(pattern.slice(0, -2))
  const [before = '', after = null] = pattern.split('*')
  if (after === null) return path === before
  return path.startsWith(before) && path.endsWith(after) && path.length >= before.length + after.length
}

export function allowedBy(path: string, patterns: string[]): boolean {
  return patterns.some((pattern) => matchesOne(path, pattern))
}

export const PROTECTED_EXACT: Record<string, true> = {
  'PROJECT.md': true,
  'README.md': true,
  'public/zing.page.json': true,
  '.gitignore': true,
}
export const PROTECTED_DEP = ['package.json', 'package-lock.json']

export function isExistingTest(path: string): boolean {
  return path.startsWith('tests/')
}
