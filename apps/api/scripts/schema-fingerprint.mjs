#!/usr/bin/env node
// Guards schema edits: changing DDL without bumping SCHEMA_VERSION leaves old
// databases on the fast path with a half-applied schema.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')
const SRC = process.env.SCHEMA_SOURCE ?? path.join(ROOT, 'apps/api/src')
const DB = path.join(SRC, 'db.ts')
export const RECORD = path.join(ROOT, 'apps/api/test/schema-fingerprints.json')

function files(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name)
    if (statSync(file).isDirectory()) out.push(...files(file))
    else if (file.endsWith('.ts') && !file.endsWith('.d.ts')) out.push(file)
  }
  return out
}

function normalize(sql) {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\$\{[^}]*\}/g, '?')
    .replace(/\s+/g, ' ')
    .replace(/;\s*$/, '')
    .trim()
    .toLowerCase()
}

/** Every DDL string in the API source, normalized and sorted. */
export function statements(dir = SRC) {
  const found = new Set()
  for (const file of files(dir)) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(/[`'"]([^`'"]*(?:CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)|ALTER\s+TABLE)[^`'"]*)[`'"]/gi)) {
      found.add(normalize(match[1]))
    }
  }
  return [...found].sort()
}

export function fingerprint(dir = SRC) {
  return createHash('sha256').update(statements(dir).join('\n')).digest('hex')
}

export function version() {
  const match = /export const SCHEMA_VERSION = (\d+)/.exec(readFileSync(DB, 'utf8'))
  if (!match) throw new Error('apps/api/src/db.ts 里找不到 SCHEMA_VERSION')
  return Number(match[1])
}

export function compare(record, current, actual) {
  if (record[current] === undefined) {
    return { ok: false, message: `版本 ${current} 没有指纹记录。如果刚改了表结构，确认 SCHEMA_VERSION 已升到 ${current}，补老库升级测试，再把 ${actual} 记进 ${path.relative(ROOT, RECORD)} 的 "${current}"` }
  }
  if (record[current] !== actual) {
    return { ok: false, message: `表结构和 SCHEMA_VERSION=${current} 记录的指纹不一致。改了建表/加列语句就把 SCHEMA_VERSION 加一（现在是 ${current}，应为 ${current + 1}），补一条老库升级测试，再记录新版本的指纹；否则恢复 DDL。` }
  }
  return { ok: true, version: current, fingerprint: actual }
}

/** The table is history: a version that shipped must keep its hash forever.
 * Two branches can bump to the same version with different DDL; the merge gate
 * must reject that instead of letting the second one overwrite the record. */
export function compareRecords(base, next) {
  const changed = []
  const missing = []
  for (const [key, value] of Object.entries(base)) {
    if (next[key] === undefined) missing.push(key)
    else if (next[key] !== value) changed.push(key)
  }
  if (!changed.length && !missing.length) return { ok: true }
  const parts = []
  if (changed.length) parts.push(`版本 ${changed.join('、')} 的指纹和 atelier 不同`)
  if (missing.length) parts.push(`版本 ${missing.join('、')} 在分支里没了`)
  return { ok: false, message: `指纹表只能往后增：${parts.join('；')}。同版本号改了结构就把 SCHEMA_VERSION 再升一版，把新结构的指纹记到新版本，已发布版本的指纹留着不动。` }
}

export function verify() {
  const current = version()
  const actual = fingerprint()
  let record
  try {
    record = JSON.parse(readFileSync(RECORD, 'utf8'))
  } catch {
    return { ok: false, message: `缺少 ${path.relative(ROOT, RECORD)}，按当前版本 ${current} 记录指纹 ${actual}` }
  }
  return compare(record, current, actual)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (args[0] === '--append-only') {
    const [baseFile, nextFile] = args.slice(1)
    const read = (file) => {
      try {
        return JSON.parse(readFileSync(file, 'utf8'))
      } catch {
        return null
      }
    }
    const base = read(baseFile)
    const next = read(nextFile)
    const result = base && next ? compareRecords(base, next) : { ok: false, message: `读不到 ${!base ? baseFile : nextFile}` }
    if (!result.ok) {
      console.error(`schema-fingerprint: ${result.message}`)
      process.exit(1)
    }
    process.exit(0)
  }
  const result = verify()
  if (!result.ok) {
    console.error(`schema-fingerprint: ${result.message}`)
    process.exit(1)
  }
  console.log(`schema-fingerprint: v${result.version} ok`)
}
