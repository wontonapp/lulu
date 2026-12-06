import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'

import type { FastifyReply, FastifyRequest } from 'fastify'

import { HttpError } from '../tasks.js'

/**
 * Mint media is addressed by database id plus file name, never by a caller
 * supplied path: the id decides the directory, the name is checked here.
 */
export type MediaScope = 'items' | 'drafts' | 'pets'

const MIME: Record<string, string> = {
  mp4: 'video/mp4',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

export interface MediaClip {
  name: string
  fileId?: string
  url: string
  poster: string
  /** 384px watermarked still for draft cards. */
  thumb?: string
  detailFileId?: string
  smallFileId?: string
  previewSmallFileId?: string
  coverUrl?: string
  /** Watermarked draft preview and the clean original it stands for. */
  previewUrl?: string
  cleanUrl?: string
  sha256?: string
  bytes?: number
  durationSec?: number
  action?: string
  /** Stills play as <img>; a pending or failed state has no file yet. */
  kind?: 'image' | 'video'
  label?: string
  pending?: boolean
  failed?: boolean
  /** Why the state clip failed, for the folded details. */
  error?: string
}

function kindOf(name: string): 'image' | 'video' {
  return /\.(png|jpe?g|webp|gif)$/i.test(name) ? 'image' : 'video'
}

export function mediaUrl(scope: MediaScope, id: string, name: string): string {
  return `/api/mint/media/${scope}/${id}/${name}`
}

/** Portrait file name inside a character's media directory. */
export const PORTRAIT = 'portrait.png'

export function posterName(name: string): string {
  const dot = name.lastIndexOf('.')
  return `${dot > 0 ? name.slice(0, dot) : name}.jpg`
}

/** One path segment: no slashes, no `..`, no leading dot. */
export function safeMediaName(name: string): string | null {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes('..') ? name : null
}

/** Names from a stored file list, skipping malformed entries. */
export function clipFileNames(files: unknown): string[] {
  if (!Array.isArray(files)) return []
  const names: string[] = []
  for (const raw of files) {
    if (raw === null || typeof raw !== 'object') continue
    const entry = raw as Record<string, unknown>
    if (entry.states !== null && typeof entry.states === 'object') {
      for (const [key, state] of Object.entries(entry.states as Record<string, Record<string, unknown>>)) {
        const declared = typeof state?.name === 'string' ? safeMediaName(state.name) : null
        if (declared) names.push(declared)
        else if (safeMediaName(key) === key) names.push(`${key}.mp4`)
      }
    }
    if (!('name' in entry)) continue
    const name = typeof entry.name === 'string' ? safeMediaName(entry.name) : null
    if (name) names.push(name)
  }
  return names
}

/** Stored file descriptors (`{name, sha256, bytes}`) become playable clips. */
export function viewClips(scope: MediaScope, id: string, files: unknown): MediaClip[] {
  if (!Array.isArray(files)) return []
  const clips: MediaClip[] = []
  for (const item of files) {
    if (item === null || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    // Platform characters keep their state videos under one container entry.
    if (entry.states !== null && typeof entry.states === 'object') {
      for (const [key, state] of Object.entries(entry.states as Record<string, Record<string, unknown>>)) {
        const name = `${key}.mp4`
        const fileId = typeof state.fileId === 'string' ? state.fileId : undefined
        const url = typeof state.url === 'string' && state.url.startsWith('/api/mint/media/') ? state.url : fileId ? `/api/mint/media/${fileId}` : mediaUrl(scope, id, name)
        const poster = typeof state.poster === 'string' && state.poster.startsWith('/api/mint/media/') ? state.poster : mediaUrl(scope, id, posterName(name))
        clips.push({
          name,
          url,
          poster,
          coverUrl: poster,
          ...(fileId ? { fileId } : {}),
          ...(typeof state.label === 'string' ? { label: state.label } : {}),
          ...(state.pending === true ? { pending: true } : {}),
          ...(state.failed === true ? { failed: true } : {}),
          ...(typeof state.error === 'string' ? { error: state.error } : {}),
        })
      }
      continue
    }
    const name = typeof entry.name === 'string' ? safeMediaName(entry.name) : null
    if (!name) continue
    const raw = mediaUrl(scope, id, name)
    const byFile = typeof entry.fileId === 'string' ? `/api/mint/media/${entry.fileId}` : raw
    const byPreview = typeof entry.previewFileId === 'string' ? `/api/mint/media/${entry.previewFileId}` : undefined
    const clean =
      scope === 'drafts'
        ? typeof entry.cleanUrl === 'string' && entry.cleanUrl.startsWith('/api/mint/media/') ? entry.cleanUrl : byFile
        : typeof entry.url === 'string' && entry.url.startsWith('/api/mint/media/') ? entry.url : byFile
    const preview =
      scope === 'drafts'
        ? typeof entry.url === 'string' && entry.url.startsWith('/api/mint/media/') ? entry.url : (byPreview ?? clean)
        : typeof entry.previewUrl === 'string' && entry.previewUrl.startsWith('/api/mint/media/') ? entry.previewUrl : (byPreview ?? clean)
    const poster =
      typeof entry.coverUrl === 'string' && entry.coverUrl.startsWith('/api/mint/media/')
        ? entry.coverUrl
        : typeof entry.coverFileId === 'string'
          ? `/api/mint/media/${entry.coverFileId}`
          : typeof entry.poster === 'string' && entry.poster.startsWith('/api/mint/media/')
            ? entry.poster
            : mediaUrl(scope, id, posterName(name))
    clips.push({
      name,
      ...(typeof entry.fileId === 'string' ? { fileId: entry.fileId } : {}),
      ...(typeof entry.detailFileId === 'string' ? { detailFileId: entry.detailFileId } : {}),
      ...(typeof entry.smallFileId === 'string' ? { smallFileId: entry.smallFileId } : {}),
      ...(typeof entry.previewSmallFileId === 'string' ? { previewSmallFileId: entry.previewSmallFileId } : {}),
      url: scope === 'drafts' ? preview : clean,
      ...(typeof entry.previewSmallFileId === 'string' ? { thumb: `/api/mint/media/${entry.previewSmallFileId}` } : {}),
      poster,
      coverUrl: poster,
      ...(typeof entry.sha256 === 'string' ? { sha256: entry.sha256 } : {}),
      ...(typeof entry.bytes === 'number' ? { bytes: entry.bytes } : {}),
      ...(typeof entry.durationSec === 'number' ? { durationSec: entry.durationSec } : {}),
      ...(typeof entry.action === 'string' ? { action: entry.action } : {}),
      ...(entry.pending === true ? { pending: true } : {}),
      ...(typeof entry.label === 'string' ? { label: entry.label } : {}),
      kind: kindOf(name),
    })
  }
  return clips
}

export function mediaRoot(dataDir: string): string {
  return path.join(dataDir, 'mint', 'media')
}

export function itemMediaPath(dataDir: string, id: string, name: string): string {
  return path.join(mediaRoot(dataDir), 'items', id, name)
}

export function draftMediaPath(dataDir: string, id: string, name: string): string {
  return path.join(mediaRoot(dataDir), 'drafts', id, name)
}

export function petMediaPath(dataDir: string, id: string, name: string): string {
  return path.join(mediaRoot(dataDir), 'pets', id, name)
}

/** Streams a file with a single byte range, which is what <video> seeking uses. */
export async function sendMedia(request: FastifyRequest, reply: FastifyReply, file: string): Promise<void> {
  const info = await stat(file).catch(() => undefined)
  if (!info?.isFile()) throw new HttpError(404, 'not_found', '文件不存在')
  const mime = MIME[path.extname(file).slice(1).toLowerCase()]
  if (!mime) throw new HttpError(404, 'not_found', '文件类型不支持')
  reply.header('cache-control', 'private, max-age=3600')
  reply.type(mime)
  const range = typeof request.headers.range === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(request.headers.range) : null
  if (!range) {
    reply.header('content-length', info.size)
    return reply.send(createReadStream(file))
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
  return reply
    .code(206)
    .header('content-range', `bytes ${start}-${end}/${info.size}`)
    .header('content-length', end - start + 1)
    .send(createReadStream(file, { start, end }))
}
