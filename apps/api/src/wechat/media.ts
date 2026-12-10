import { createCipheriv, createDecipheriv, randomUUID } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { safeFilename } from '@atelier/storage'
import { Agent } from 'undici'

import { resolveFetchTarget, type FetchTarget } from '../fetch-target.js'
import { DEFAULT_CDN_BASE } from './api.js'
import type { MessageItem } from './types.js'
import { WechatError } from './types.js'

const MAX_BYTES = 25 * 1024 * 1024
const TIMEOUT_MS = 60_000
const MAX_REDIRECTS = 3
/** WeChat only serves media from its own CDN; the fake bridge in tests is loopback. */
const WEIXIN_CDN = 'cdn.weixin.qq.com'
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1'])
const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '').toLowerCase()

/** Official CDN plus whatever WECHAT_MEDIA_HOSTS adds, so a new upstream name needs no release. */
function trusted(host: string): boolean {
  const extra = (process.env.WECHAT_MEDIA_HOSTS ?? '').split(',').map((name) => name.trim().toLowerCase()).filter((name) => name !== '')
  return host === WEIXIN_CDN || host.endsWith(`.${WEIXIN_CDN}`) || extra.some((name) => host === name || host.endsWith(`.${name}`))
}

export function mediaUrl(raw: string, allowLoopback = false): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new WechatError('upstream_error', '微信文件地址不对', 502)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new WechatError('upstream_error', '微信文件地址不是 http(s)', 502)
  const host = hostOf(url)
  if (LOOPBACK.has(host)) {
    if (!allowLoopback) throw new WechatError('upstream_error', `微信文件地址是回环，只有测试环境放行（${host}）`, 502)
    return url
  }
  if (!trusted(host)) throw new WechatError('upstream_error', `微信文件地址不是微信的（${host}）`, 502)
  if (url.protocol !== 'https:') throw new WechatError('upstream_error', '微信文件地址不是 https', 502)
  return url
}

/** Validated addresses; loopback is only reachable when explicitly allowed. */
export async function targetOf(url: URL, allowLoopback = false): Promise<FetchTarget> {
  const host = hostOf(url)
  if (!allowLoopback || !LOOPBACK.has(host)) return resolveFetchTarget(url, [])
  const family = host === '::1' ? 6 : 4
  const answers = host === 'localhost' ? await dnsLookup('localhost', { all: true }) : [{ address: host, family }]
  return { url, addresses: answers.map((entry) => ({ address: entry.address, family: entry.family as 4 | 6 })) }
}

export interface SavedMedia {
  entry: string
  name: string
}

function keyOf(item: { media?: { aes_key?: string } }, aeskey?: string): Buffer | undefined {
  if (aeskey && /^[0-9a-f]{32}$/i.test(aeskey)) return Buffer.from(aeskey, 'hex')
  if (!item.media?.aes_key) return undefined
  const raw = Buffer.from(item.media.aes_key, 'base64')
  if (raw.length === 16) return raw
  const text = raw.toString('latin1')
  if (raw.length === 32 && /^[0-9a-f]{32}$/i.test(text)) return Buffer.from(text, 'hex')
  return undefined
}

export function encryptUpload(bytes: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-ecb', key, null)
  return Buffer.concat([cipher.update(bytes), cipher.final()])
}

function decrypt(bytes: Buffer, key: Buffer): Buffer {
  try {
    const decipher = createDecipheriv('aes-128-ecb', key, null)
    return Buffer.concat([decipher.update(bytes), decipher.final()])
  } catch {
    throw new WechatError('upstream_error', '微信文件解不开', 502)
  }
}

async function get(url: URL, allowLoopback: boolean, signal?: AbortSignal): Promise<{ location?: string; bytes: Buffer }> {
  const target = await targetOf(url, allowLoopback).catch((error: Error) => {
    throw new WechatError('connect_failed', `微信文件地址被拒：${error.message}`, 502)
  })
  const first = target.addresses[0]!
  const agent = new Agent({
    connect: {
      lookup: (_host, options, callback) => {
        if (options.all) callback(null, target.addresses)
        else callback(null, first.address, first.family)
      },
    },
  })
  try {
    let response: Response
    try {
      const timeout = AbortSignal.timeout(TIMEOUT_MS)
      response = await fetch(url, { redirect: 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout, dispatcher: agent } as RequestInit & { dispatcher: Agent })
    } catch {
      throw new WechatError('connect_failed', '微信文件没下载下来', 502)
    }
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel()
      return { location, bytes: Buffer.alloc(0) }
    }
    if (!response.ok) throw new WechatError('upstream_error', `微信文件下载返回 ${response.status}`, 502)
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > MAX_BYTES) throw new WechatError('invalid_input', '文件超过 25 MB')
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > MAX_BYTES) throw new WechatError('invalid_input', '文件超过 25 MB')
    return { bytes }
  } finally {
    await agent.close().catch(() => undefined)
  }
}

async function download(raw: string, allowLoopback: boolean, signal?: AbortSignal): Promise<Buffer> {
  let url = mediaUrl(raw, allowLoopback)
  for (let hop = 0; ; hop += 1) {
    const answer = await get(url, allowLoopback, signal)
    if (answer.location === undefined) return answer.bytes
    if (hop >= MAX_REDIRECTS) throw new WechatError('upstream_error', '微信文件跳转次数太多', 502)
    url = mediaUrl(new URL(answer.location, url).href, allowLoopback)
  }
}

function urlOf(item: MessageItem, kind: 'image' | 'file' | 'video' | 'voice'): string {
  const media = kind === 'image' ? item.image_item?.media : kind === 'file' ? item.file_item?.media : kind === 'video' ? item.video_item?.media : item.voice_item?.media
  if (!media) throw new WechatError('upstream_error', '微信消息里没有文件地址', 502)
  if (media.full_url) return media.full_url
  if (!media.encrypt_query_param) throw new WechatError('upstream_error', '微信消息里没有下载参数', 502)
  return `${DEFAULT_CDN_BASE}/download?encrypted_query_param=${encodeURIComponent(media.encrypt_query_param)}`
}

function pick(item: MessageItem, kind: 'image' | 'file' | 'video' | 'voice'): { name: string; key?: Buffer } {
  const stamp = randomUUID()
  if (kind === 'image') return { name: `wechat-${stamp}.jpg`, key: keyOf(item.image_item ?? {}, item.image_item?.aeskey) }
  if (kind === 'video') return { name: `wechat-${stamp}.mp4`, key: keyOf(item.video_item ?? {}) }
  if (kind === 'voice') return { name: `wechat-${stamp}.silk`, key: keyOf(item.voice_item ?? {}) }
  const given = item.file_item?.file_name ? safeFilename(item.file_item.file_name).slice(-80) : ''
  return { name: given ? `wechat-${stamp}-${given}` : `wechat-${stamp}.bin`, key: keyOf(item.file_item ?? {}) }
}

/** Downloads one inbound item into `staging/<user>/<token>/`. */
export async function saveInbound(
  roots: { staging: string },
  userId: string,
  item: MessageItem,
  kind: 'image' | 'file' | 'video' | 'voice',
  options: { allowLoopback?: boolean; signal?: AbortSignal } = {},
): Promise<SavedMedia> {
  const amount = item.file_item?.len ? Number(item.file_item.len) : 0
  if (amount > MAX_BYTES) throw new WechatError('invalid_input', '文件超过 25 MB')
  const bytes = await download(urlOf(item, kind), options.allowLoopback === true, options.signal)
  const { name, key } = pick(item, kind)
  if (kind !== 'image' && !key) throw new WechatError('upstream_error', '微信文件缺少解密密钥', 502)
  const plain = key ? decrypt(bytes, key) : bytes
  if (plain.length > MAX_BYTES) throw new WechatError('invalid_input', '文件超过 25 MB')
  const token = randomUUID()
  const dir = path.join(roots.staging, userId, token)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  const target = path.join(dir, name)
  await writeFile(target, plain, { mode: 0o600 })
  await chmod(target, 0o600)
  return { entry: `staging/${userId}/${token}/${name}`, name }
}
