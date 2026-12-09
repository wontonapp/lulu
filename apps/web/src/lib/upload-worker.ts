/// <reference lib="webworker" />
import { sha256 } from '@noble/hashes/sha2.js'

type Job = { id: string; file: File }

const HEIC = /\.(heic|heif)$/i

function renamed(name: string, ext: string): string {
  return `${name.replace(/\.[^.]*$/, '')}${ext}`
}

export async function prepare(file: File): Promise<{ blob: Blob; name: string; transform: string; sha256: string }> {
  const isHeic = HEIC.test(file.name) || /hei[cf]/i.test(file.type)
  let blob: Blob = file
  let name = file.name
  let transform = 'none'
  if ((file.type.startsWith('image/') || isHeic) && !/image\/(gif|svg\+xml)/.test(file.type)) {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('no canvas')
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      bitmap.close()
      let out = await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 })
      if (out.type === 'image/webp') {
        blob = out
        name = file.name
        transform = 'webp-v1'
      } else if (/image\/(png|webp)/.test(file.type)) {
        if (out.type !== 'image/png') out = await canvas.convertToBlob({ type: 'image/png' })
        if (out.type === 'image/png' && (scale < 1 || out.size < file.size)) {
          blob = out
          name = file.name.replace(/\.[^.]*$/, '.png')
        }
      } else {
        out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 })
        blob = out
        name = renamed(file.name, '.jpg')
        transform = 'jpeg-v1'
      }
    } catch {
      if (!isHeic) return { blob: file, name: file.name, transform: 'none', sha256: digest(new Uint8Array(await file.arrayBuffer())) }
      transform = 'heic-webp-v1'
      name = file.name
    }
  }
  const bytes = new Uint8Array(await blob.arrayBuffer())
  return { blob, name, transform, sha256: digest(bytes) }
}

function digest(bytes: Uint8Array): string {
  return Array.from(sha256(bytes), (one) => one.toString(16).padStart(2, '0')).join('')
}

self.onmessage = (event: MessageEvent<Job>) => {
  const { id, file } = event.data
  void prepare(file).then(
    (result) => self.postMessage({ id, ...result }),
    (error: unknown) => self.postMessage({ id, error: error instanceof Error ? error.message : String(error) }),
  )
}
