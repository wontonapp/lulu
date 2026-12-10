import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const answer = vi.fn()

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: (...args: unknown[]) => answer(...args),
}))

const { canSeeImages } = await import('../src/vision.js')

const target = (model: string) => ({ source: 'own', model, languageModel: {} }) as never

beforeEach(() => {
  answer.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('vision probe', () => {
  it('is true for an answered red image and cached', async () => {
    answer.mockResolvedValue({ text: '红色' })
    expect(await canSeeImages(target('red'))).toBe(true)
    expect(await canSeeImages(target('red'))).toBe(true)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('caches an image refusal instead of probing every step', async () => {
    const save = vi.fn()
    answer.mockRejectedValue(Object.assign(new Error('bad image'), { status: 400 }))
    expect(await canSeeImages(target('text'), { save })).toBe(false)
    expect(await canSeeImages(target('text'), { save })).toBe(false)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(false)
  })

  it('treats a wrong or empty answer as unable to see and caches it', async () => {
    const save = vi.fn()
    answer.mockResolvedValue({ text: '蓝色' })
    expect(await canSeeImages(target('wrong'), { save })).toBe(false)
    answer.mockResolvedValue({ text: '' })
    expect(await canSeeImages(target('empty'), { save })).toBe(false)
    expect(save).toHaveBeenCalledWith(false)
  })

  it('cools down after a transport failure', async () => {
    vi.useFakeTimers()
    answer.mockRejectedValue(Object.assign(new Error('boom'), { status: 502 }))
    expect(await canSeeImages(target('flaky'))).toBe('unavailable')
    expect(await canSeeImages(target('flaky'))).toBe('unavailable')
    expect(answer).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 61_000)
    answer.mockResolvedValue({ text: '红色' })
    expect(await canSeeImages(target('flaky'))).toBe(true)
    expect(answer).toHaveBeenCalledTimes(2)
  })

  it('uses a stored answer without a request', async () => {
    expect(await canSeeImages(target('stored'), { cached: false })).toBe(false)
    expect(answer).not.toHaveBeenCalled()
  })
})
