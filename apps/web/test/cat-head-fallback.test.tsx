// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { forgetImages } from '../src/components/cat-head/blur'
import { AgentAvatar, AgentStage } from '../src/features/agents/avatar'

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  cleanup()
  forgetImages()
  window.localStorage.clear()
})

const head = (box: HTMLElement) => box.querySelector('[data-cat-head]')
const image = (box: HTMLElement) => box.querySelector('img')!

describe('a picture that has not arrived', () => {
  it('holds the place without a drawing or the name', () => {
    const { container } = render(<AgentAvatar src="/a.png" name="三花" />)
    expect(head(container)).toBeNull()
    expect(container.querySelector('[data-image-wait]')).not.toBeNull()
    expect(container.textContent).toBe('')
    expect(image(container).getAttribute('alt')).toBe('')
  })

  it('is simply there the next time it is shown', () => {
    const first = render(<AgentAvatar src="/a.png" name="三花" />)
    fireEvent.load(image(first.container))
    first.unmount()

    const { container } = render(<AgentAvatar src="/a.png" name="三花" />)
    expect(container.querySelector('[data-image-wait]')).toBeNull()
    expect(container.querySelector('[data-image-blur]')).toBeNull()
  })

  describe('on a device that has seen it', () => {
    /** The picture paints once, then the page is opened afresh. */
    async function reopened(src: string, between: () => void = () => undefined): Promise<HTMLElement> {
      const first = render(<AgentAvatar src={src} name="三花" />)
      Object.defineProperty(image(first.container), 'naturalWidth', { value: 64 })
      Object.defineProperty(image(first.container), 'naturalHeight', { value: 64 })
      fireEvent.load(image(first.container))
      first.unmount()
      between()
      vi.resetModules()
      const page = await import('@testing-library/react')
      const { AgentAvatar: Fresh } = await import('../src/features/agents/avatar')
      return page.render(<Fresh src={src} name="三花" />).container
    }

    beforeEach(() => {
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => undefined } as unknown as CanvasRenderingContext2D)
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,AAAA')
    })
    afterEach(() => vi.restoreAllMocks())

    it('shows its own colours while it loads again', async () => {
      const box = await reopened('/a.png')
      expect(box.querySelector('[data-image-blur]')).not.toBeNull()
      expect(head(box)).toBeNull()
    })

    it('keeps nothing of an address that carries a query', async () => {
      const box = await reopened('/a.png?token=abc')
      expect(box.querySelector('[data-image-blur]')).toBeNull()
      expect(JSON.stringify({ ...window.localStorage })).not.toContain('abc')
    })

    it('shows the next account nothing of it', async () => {
      const box = await reopened('/a.png', forgetImages)
      expect(box.querySelector('[data-image-blur]')).toBeNull()
    })
  })

  it('draws the head and shows no alt text when the picture fails', () => {
    const { container } = render(<AgentAvatar src="/a.png" name="三花" />)
    fireEvent.error(image(container))
    expect(head(container)).not.toBeNull()
    expect(container.textContent).toBe('')
  })

  it('does the same under the conversation header', () => {
    const { container } = render(<AgentStage clip={null} portrait="/p.png" name="三花" />)
    expect(head(container)).toBeNull()
    expect(container.textContent).toBe('')
    fireEvent.error(image(container))
    expect(head(container)).not.toBeNull()
    expect(container.textContent).toBe('')
  })

  it('draws a head when there is no picture at all', () => {
    const { container } = render(<AgentAvatar src={null} name="三花" />)
    expect(head(container)).not.toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('')
  })
})
