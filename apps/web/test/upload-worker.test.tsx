// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from 'vitest'

import { prepare } from '../src/lib/upload-worker'

beforeAll(() => {
  Object.defineProperty(Blob.prototype, 'arrayBuffer', {
    value: function (this: Blob) {
      return new Promise<ArrayBuffer>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as ArrayBuffer)
        reader.readAsArrayBuffer(this)
      })
    },
  })
})
afterEach(() => vi.unstubAllGlobals())

function canvas(): void {
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext(): { drawImage: () => void } { return { drawImage: () => undefined } }
    convertToBlob({ type }: { type: string }): Promise<Blob> {
      const actual = type === 'image/webp' ? 'image/png' : type
      return Promise.resolve(new Blob([new Uint8Array(10)], { type: actual }))
    }
  })
}

it('keeps PNG and its name when WebP is unavailable and the canvas returns PNG', async () => {
  canvas()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 2, height: 2, close: () => undefined }))
  const result = await prepare(new File([new Uint8Array([1])], 'logo.png', { type: 'image/png' }))
  expect(result.blob.type).toBe('image/png')
  expect(result.name).toBe('logo.png')
  expect(result.transform).toBe('none')
})

it('keeps a scaled PNG as PNG with an allowed transform', async () => {
  canvas()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 3200, height: 2400, close: () => undefined }))
  const result = await prepare(new File([new Uint8Array(1)], 'large.png', { type: 'image/png' }))
  expect(result.blob.type).toBe('image/png')
  expect(result.name).toBe('large.png')
  expect(result.blob.size).toBe(10)
  expect(['none', 'webp-v1', 'jpeg-v1', 'heic-webp-v1']).toContain(result.transform)
})

it('renames a scaled WebP when the fallback bytes are PNG', async () => {
  canvas()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 3200, height: 2400, close: () => undefined }))
  const result = await prepare(new File([new Uint8Array(1)], 'large.webp', { type: 'image/webp' }))
  expect(result.blob.type).toBe('image/png')
  expect(result.name).toBe('large.png')
  expect(result.transform).toBe('none')
})

it('still uses JPEG for an opaque format when WebP is unavailable', async () => {
  canvas()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 2, height: 2, close: () => undefined }))
  const result = await prepare(new File([new Uint8Array([1])], 'photo.jpg', { type: 'image/jpeg' }))
  expect(result.blob.type).toBe('image/jpeg')
  expect(result.name).toBe('photo.jpg')
  expect(result.transform).toBe('jpeg-v1')
})

it('treats an empty MIME HEIC from a file manager as an image', async () => {
  vi.stubGlobal('createImageBitmap', async () => { throw new Error('no decoder') })
  const result = await prepare(new File([new Uint8Array([1])], 'IMG_1.heic', { type: '' }))
  expect(result.transform).toBe('heic-webp-v1')
})
