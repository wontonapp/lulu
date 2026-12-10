// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AttachmentTile, FileTiles } from '@/features/chat/attachment-tile'
import { StopButton } from '@/features/chat/composer-bar'

beforeEach(() => {
  // jsdom has neither; give spyOn something to wrap and take it all back afterwards.
  URL.createObjectURL ??= () => ''
  URL.revokeObjectURL ??= () => undefined
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:thumb')
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete document.documentElement.dataset.sending
})

describe('composer pieces', () => {
  it('takes one picked file away and leaves the others', () => {
    const files = [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')]
    const onRemove = vi.fn()
    render(<FileTiles files={files} onRemove={onRemove} />)
    const remove = screen.getByRole('button', { name: /b\.txt/ }) as HTMLButtonElement
    remove.focus()
    expect(document.activeElement).toBe(remove)
    fireEvent.click(remove)
    expect(onRemove).toHaveBeenCalledWith(1)
  })

  it('holds an update while files are picked and releases them when the row empties', () => {
    const files = [new File(['a'], 'a.txt')]
    const view = render(<FileTiles files={files} onRemove={() => undefined} />)
    expect(document.documentElement.dataset.sending).toBe('true')
    view.rerender(<FileTiles files={[]} onRemove={() => undefined} />)
    expect(document.documentElement.dataset.sending).toBe('')
  })

  it('shows a picture as its thumbnail and lets go of it when the file leaves', () => {
    const files = [new File(['x'], 'cat.png', { type: 'image/png' }), new File(['y'], 'notes.pdf', { type: 'application/pdf' })]
    const view = render(<FileTiles files={files} onRemove={() => undefined} />)
    expect(view.container.querySelectorAll('img')).toHaveLength(1)
    view.rerender(<FileTiles files={[files[1]!]} onRemove={() => undefined} />)
    expect(view.container.querySelectorAll('img')).toHaveLength(0)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:thumb')
  })

  it('says on the tile that a file is still uploading or did not make it, and retries the failed one', () => {
    const onRetry = vi.fn()
    render(
      <>
        <AttachmentTile name="a.zip" type="application/zip" state="uploading" percent={40} />
        <AttachmentTile name="b.zip" type="application/zip" state="failed" error="断网了" onRetry={onRetry} />
      </>,
    )
    expect(screen.getByRole('group', { name: /a\.zip.*40%/ })).toBeTruthy()
    expect(screen.getByRole('group', { name: /b\.zip.*断网了/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /b\.zip/ }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('offers nothing to press on a failed tile that cannot retry by itself', () => {
    render(<AttachmentTile name="b.zip" type="application/zip" state="failed" error="断网了" />)
    expect(screen.getByRole('group', { name: /b\.zip.*断网了/ })).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('cannot be stopped twice while the stop is on its way', () => {
    const onClick = vi.fn()
    render(<StopButton stopping onClick={onClick} />)
    const button = screen.getByRole('button') as HTMLButtonElement
    fireEvent.click(button)
    expect(button.disabled).toBe(true)
    expect(onClick).not.toHaveBeenCalled()
  })
})
