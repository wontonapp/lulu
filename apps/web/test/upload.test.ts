import { describe, expect, it, vi } from 'vitest'

import { uploadMissing } from '../src/lib/upload'

describe('uploadMissing', () => {
  it('uploads one file at a time and keeps the order', async () => {
    const files = [new File(['a'], 'a.jpg'), new File(['b'], 'b.jpg')]
    const calls: string[] = []
    const progress: string[] = []
    const out = await uploadMissing(
      files,
      new Map(),
      async (file) => {
        calls.push(file.name)
        return `uploads/${file.name}`
      },
      (done, total, name) => progress.push(`${done + 1}/${total}:${name}`),
    )
    expect(calls).toEqual(['a.jpg', 'b.jpg'])
    expect(out).toEqual(['uploads/a.jpg', 'uploads/b.jpg'])
    expect(progress).toEqual(['1/2:a.jpg', '2/2:b.jpg'])
  })

  it('skips files a failed attempt already uploaded', async () => {
    const first = new File(['a'], 'a.jpg')
    const second = new File(['b'], 'b.jpg')
    const uploaded = new Map([[first, 'uploads/a.jpg']])
    const sent: string[] = []
    const out = await uploadMissing(
      [first, second],
      uploaded,
      async (file) => {
        sent.push(file.name)
        return `uploads/${file.name}`
      },
      () => undefined,
    )
    expect(sent).toEqual(['b.jpg'])
    expect(out).toEqual(['uploads/a.jpg', 'uploads/b.jpg'])
    expect(uploaded.get(second)).toBe('uploads/b.jpg')
  })

  it('keeps what succeeded when a later file fails, so a retry only sends the rest', async () => {
    const first = new File(['a'], 'a.jpg')
    const second = new File(['b'], 'b.jpg')
    const uploaded = new Map<File, string>()
    await expect(
      uploadMissing(
        [first, second],
        uploaded,
        async (file) => {
          if (file.name === 'b.jpg') throw new Error('offline')
          return 'uploads/a.jpg'
        },
        () => undefined,
      ),
    ).rejects.toThrow('offline')
    expect(uploaded.get(first)).toBe('uploads/a.jpg')
    expect(uploaded.has(second)).toBe(false)
    const retried = vi.fn(async (file: File) => `uploads/${file.name}`)
    expect(await uploadMissing([first, second], uploaded, retried, () => undefined)).toEqual(['uploads/a.jpg', 'uploads/b.jpg'])
    expect(retried).toHaveBeenCalledTimes(1)
    expect(retried).toHaveBeenCalledWith(second)
  })
})
