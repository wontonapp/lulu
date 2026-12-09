// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ImageViewer } from '../src/features/chat/image-viewer'
import type { Deliverable } from '../src/lib/types'

const images: Deliverable[] = [
  { id: 'a', name: '第一版.png', path: '', size: 1, mime: 'image/png' },
  { id: 'b', name: '第二版.png', path: '', size: 1, mime: 'image/png' },
]

afterEach(cleanup)

describe('image viewer', () => {
  it('pages forward and back and stops at the ends', () => {
    render(<ImageViewer images={images} start={0} onClose={() => undefined} />)
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByText('2 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByText('2 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByText('1 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByText('1 / 2')).toBeTruthy()
  })

  it('clamps an out-of-range start', () => {
    render(<ImageViewer images={images} start={99} onClose={() => undefined} />)
    expect(screen.getByText('2 / 2')).toBeTruthy()
    cleanup()
    render(<ImageViewer images={images} start={-3} onClose={() => undefined} />)
    expect(screen.getByText('1 / 2')).toBeTruthy()
  })

  it('survives an empty set and closes with Escape', async () => {
    const { container } = render(<ImageViewer images={[]} start={5} onClose={() => undefined} />)
    expect(container.firstChild).toBeNull()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    cleanup()
    const onClose = vi.fn()
    render(<ImageViewer images={images} start={1} onClose={onClose} />)
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('closes on backdrop but not on the picture', async () => {
    const onClose = vi.fn()
    const { container } = render(<ImageViewer images={images} start={0} onClose={onClose} />)
    fireEvent.click(container.querySelector('img')!)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(container.querySelector('img')!.parentElement!)
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('steps with the arrow buttons', () => {
    render(<ImageViewer images={images} start={0} onClose={() => undefined} />)
    fireEvent.click(screen.getAllByRole('button').at(-1)!)
    expect(screen.getByText('2 / 2')).toBeTruthy()
  })
})
