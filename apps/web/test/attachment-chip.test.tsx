// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { AttachmentChip } from '../src/features/chat/attachment-chip'
import { dropKept } from '../src/lib/kept'

const made: string[] = []
const revoked: string[] = []
let release: Array<() => void> = []

beforeEach(() => {
  made.length = 0
  revoked.length = 0
  release = []
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => release.push(() => resolve(new Response(new Blob(['x'])))))))
  URL.createObjectURL = () => {
    made.push(`blob:kept-${made.length + 1}`)
    return made.at(-1)!
  }
  URL.revokeObjectURL = (url: string) => void revoked.push(url)
})
afterEach(() => {
  cleanup()
  dropKept()
  vi.unstubAllGlobals()
})

const picture = (): HTMLImageElement => screen.getByRole('button').querySelector('img')!
/** Shows the picture, lets it load, and waits for the copy to be kept (or not). */
async function look(path: string, arrive = true): Promise<void> {
  render(<AttachmentChip taskId="t1" path={path} />)
  fireEvent.load(picture())
  if (!arrive) return
  await waitFor(() => expect(release.length).toBeGreaterThan(0))
  const before = made.length
  release.splice(0).forEach((go) => go())
  await waitFor(() => expect(made.length).toBeGreaterThan(before))
  cleanup()
}

it('holds a picture\'s room before the picture has loaded', () => {
  render(<AttachmentChip taskId="t1" path="uploads/IMG_2546.jpg" />)
  // Nothing has loaded in jsdom: the frame's size must not depend on it.
  expect(picture().complete && picture().naturalHeight > 0).toBe(false)
  expect(Number(picture().getAttribute('width'))).toBeGreaterThan(0)
  expect(Number(picture().getAttribute('height'))).toBeGreaterThan(0)
})

it('keeps a file that is not a picture as its name', () => {
  render(<AttachmentChip taskId="t1" path="uploads/notes.pdf" />)
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.getByText('notes.pdf')).toBeTruthy()
})

it('shows a picture already seen without asking the server again', async () => {
  await look('uploads/a.jpg')
  render(<AttachmentChip taskId="t1" path="uploads/a.jpg" />)
  expect(picture().getAttribute('src')).toBe(made[0])
})

it('lets go of every kept picture on sign-out', async () => {
  await look('uploads/a.jpg')
  await look('uploads/b.jpg')
  dropKept()
  expect(revoked.sort()).toEqual([...made].sort())
  render(<AttachmentChip taskId="t1" path="uploads/a.jpg" />)
  expect(picture().getAttribute('src')).toContain('/api/tasks/t1/files/content')
})

it('does not keep a picture that was still on its way at sign-out', async () => {
  await look('uploads/late.jpg', false)
  await waitFor(() => expect(release.length).toBe(1))
  dropKept()
  release.splice(0).forEach((go) => go())
  await new Promise((resolve) => setTimeout(resolve, 20))
  cleanup()
  expect(made.filter((url) => !revoked.includes(url))).toEqual([])
  render(<AttachmentChip taskId="t1" path="uploads/late.jpg" />)
  expect(picture().getAttribute('src')).toContain('/api/tasks/t1/files/content')
})

it('drops the picture looked at longest ago once there are very many, and lets its copy go', async () => {
  await look('uploads/first.jpg')
  await look('uploads/second.jpg')
  // Looking at the first again makes the second the oldest.
  render(<AttachmentChip taskId="t1" path="uploads/first.jpg" />)
  cleanup()
  for (let index = 0; index < 59; index += 1) await look(`uploads/more-${index}.jpg`)
  expect(revoked).toEqual([made[1]])
  render(<AttachmentChip taskId="t1" path="uploads/first.jpg" />)
  expect(picture().getAttribute('src')).toBe(made[0])
})
