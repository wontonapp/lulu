import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

const TEXT_MAX = 256 * 1024
const LINE_MAX = 4_000

export interface DiffLine {
  type: ' ' | '-' | '+'
  text: string
}

export interface DiffFile {
  path: string
  status: 'added' | 'removed' | 'changed' | 'binary'
  /** Only changed text files carry lines. */
  lines?: DiffLine[]
}

async function filesUnder(root: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true }).catch(() => [])) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...(await filesUnder(root, rel)))
    else if (entry.isFile()) out.push(rel)
  }
  return out.sort()
}

const isText = (body: Buffer): boolean => !body.subarray(0, 4_096).includes(0)

/** Line diff with a longest-common-subsequence table; long files mark the middle instead of filling memory. */
function diffLines(left: string[], right: string[]): DiffLine[] {
  if (left.length === 0 || right.length === 0) {
    return [...left.map((text) => ({ type: '-' as const, text })), ...right.map((text) => ({ type: '+' as const, text }))]
  }
  if (left.length * right.length > 4_000_000) {
    let start = 0
    while (start < left.length && start < right.length && left[start] === right[start]) start++
    let end = 0
    while (end < left.length - start && end < right.length - start && left[left.length - 1 - end] === right[right.length - 1 - end]) end++
    return [
      ...left.slice(0, start).map((text) => ({ type: ' ' as const, text })),
      ...left.slice(start, left.length - end).map((text) => ({ type: '-' as const, text })),
      ...right.slice(start, right.length - end).map((text) => ({ type: '+' as const, text })),
      ...left.slice(left.length - end).map((text) => ({ type: ' ' as const, text })),
    ]
  }
  const width = right.length + 1
  const table = new Uint32Array((left.length + 1) * width)
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      table[i * width + j] = left[i] === right[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!)
    }
  }
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      lines.push({ type: ' ', text: left[i]! })
      i++
      j++
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      lines.push({ type: '-', text: left[i]! })
      i++
    } else {
      lines.push({ type: '+', text: right[j]! })
      j++
    }
  }
  while (i < left.length) lines.push({ type: '-', text: left[i++]! })
  while (j < right.length) lines.push({ type: '+', text: right[j++]! })
  return lines
}

/** Changed files between two version directories, text compared line by line. */
export async function diffVersions(from: string, to: string): Promise<DiffFile[]> {
  const left = new Set(await filesUnder(from))
  const right = new Set(await filesUnder(to))
  const names = [...new Set([...left, ...right])].sort()
  const files: DiffFile[] = []
  for (const name of names) {
    if (!right.has(name)) {
      files.push({ path: name, status: 'removed' })
      continue
    }
    if (!left.has(name)) {
      files.push({ path: name, status: 'added' })
      continue
    }
    const [a, b] = await Promise.all([readFile(path.join(from, name)), readFile(path.join(to, name))])
    if (a.equals(b)) continue
    if (!isText(a) || !isText(b) || a.length > TEXT_MAX || b.length > TEXT_MAX) {
      files.push({ path: name, status: 'binary' })
      continue
    }
    const leftLines = a.toString('utf8').split('\n')
    const rightLines = b.toString('utf8').split('\n')
    if (leftLines.length > LINE_MAX || rightLines.length > LINE_MAX) files.push({ path: name, status: 'binary' })
    else files.push({ path: name, status: 'changed', lines: diffLines(leftLines, rightLines) })
  }
  return files
}
