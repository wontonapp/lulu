import { randomUUID } from 'node:crypto'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { safeFilename } from '@atelier/storage'

import type { ChannelName, InboundResource } from './types.js'

export interface SavedAttachment {
  entry: string
  name: string
}

const EXT: Record<InboundResource['kind'], string> = { image: '.jpg', file: '.bin', voice: '.silk', video: '.mp4' }

function nameOf(channel: ChannelName, resource: InboundResource): string {
  const stamp = randomUUID()
  const prefix = resource.kind === 'image' ? 'image' : resource.kind === 'voice' ? 'voice' : resource.kind === 'video' ? 'video' : 'file'
  const given = resource.name ? safeFilename(resource.name).slice(-80) : ''
  const ext = resource.ext ?? (resource.kind === 'voice' && channel === 'feishu' ? '.opus' : EXT[resource.kind])
  return given === '' ? `${prefix}-${stamp}${ext}` : `${prefix}-${stamp}-${given}`
}

/** Writes downloaded bytes under the user's staging directory tasks.ingestUploads reads. */
export async function saveInbound(stagingRoot: string, userId: string, channel: ChannelName, resource: InboundResource, bytes: Buffer): Promise<SavedAttachment> {
  const name = nameOf(channel, resource)
  const token = randomUUID()
  const dir = path.join(stagingRoot, userId, token)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  const target = path.join(dir, name)
  await writeFile(target, bytes, { mode: 0o600 })
  await chmod(target, 0o600)
  return { entry: `staging/${userId}/${token}/${name}`, name }
}

