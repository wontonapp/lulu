import { describe, expect, it } from 'vitest'

import { loadConfig } from '../src/config.js'

describe('generation backend config', () => {
  it('reads an image backend with standard fields, extra and a device default', () => {
    const config = loadConfig({
      ZING_IMAGE_BACKENDS: JSON.stringify([{ id: 'img', type: 'openai-images', baseUrl: 'http://127.0.0.1:18190/', model: 'm', size: '2048x2048', healthUrl: 'http://127.0.0.1:18190/', apiKeyFile: '/run/k', extra: { steps: 6, quality: 'high' } }]),
    })
    expect(config.imageBackends).toEqual([{ id: 'img', type: 'openai-images', baseUrl: 'http://127.0.0.1:18190', model: 'm', size: '2048x2048', healthUrl: 'http://127.0.0.1:18190/', apiKeyFile: '/run/k', extra: { steps: 6, quality: 'high' }, label: 'img', device: 'img', maxConcurrent: 1 }])
  })

  it('shares one device name across image and video backends', () => {
    const config = loadConfig({
      ZING_GEN_BACKENDS: JSON.stringify([{ id: 'vid', type: 'h3-http', url: 'http://127.0.0.1:17860', device: 'gpu' }]),
      ZING_IMAGE_BACKENDS: JSON.stringify([{ id: 'img', type: 'openai-images', baseUrl: 'http://127.0.0.1:18190', device: 'gpu' }]),
    })
    expect(config.genBackends[0]!.device).toBe('gpu')
    expect(config.imageBackends[0]!.device).toBe('gpu')
    expect(config.genBackends[0]!.edge).toBe(768)
    expect(loadConfig({ ZING_VIDEO_EDGE: '1024', ZING_GEN_BACKENDS: JSON.stringify([{ id: 'vid', type: 'h3-http', url: 'http://x' }]) }).genBackends[0]!.edge).toBe(1024)
  })

  it('refuses bad image entries instead of guessing', () => {
    expect(() => loadConfig({ ZING_IMAGE_BACKENDS: '{}' })).toThrow(/JSON array/)
    expect(() => loadConfig({ ZING_IMAGE_BACKENDS: JSON.stringify([{ id: 'i', type: 'h3-http', baseUrl: 'http://x' }]) })).toThrow(/unknown type/)
    expect(() => loadConfig({ ZING_IMAGE_BACKENDS: JSON.stringify([{ id: 'i', type: 'openai-images', url: 'http://x', extra: { nested: { a: 1 } } }]) })).toThrow(/extra.nested/)
    expect(() => loadConfig({ ZING_IMAGE_BACKENDS: JSON.stringify([{ id: 'i', type: 'openai-images', baseUrl: 'http://x', device: 'BAD NAME' }]) })).toThrow(/device/)
    expect(() => loadConfig({ ZING_VIDEO_EDGE: '1000' })).toThrow(/multiple of 32/)
    expect(() => loadConfig({ ZING_IMAGE_BACKENDS: JSON.stringify([{ id: 'i', type: 'openai-images', baseUrl: 'http://x', size: 'big' }]) })).toThrow(/size/)
  })
})
