// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentStage } from '../src/features/agents/avatar'
import { usePetTap } from '../src/features/pets/sound'
import type { MediaClip } from '../src/features/pets/types'

const idle: MediaClip = { name: 'idle-1', url: '/idle.mp4', poster: '/idle.jpg', kind: 'video' }
const signature: MediaClip = { name: 'signature-1', url: '/sig.mp4', poster: '/sig.jpg', kind: 'video' }

function Harness() {
  const tap = usePetTap([idle, signature])
  return (
    <AgentStage
      clip={tap.clip ?? idle}
      mode={tap.clip ? 'once' : 'loop'}
      portrait={null}
      name="三花"
      onTap={tap.tap}
      token={tap.token}
      onClipEnd={tap.end}
    />
  )
}

const video = () => document.querySelector('video') as HTMLVideoElement

beforeEach(() => {
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined) as unknown as () => Promise<void>
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})
afterEach(cleanup)

describe('tapping the header pet', () => {
  it('plays the signature clip once, silent, then falls back to the loop', () => {
    render(<Harness />)
    fireEvent.click(screen.getByLabelText('跟三花打招呼'))
    expect(video().muted).toBe(true)
    expect(video().getAttribute('src')).toBe(signature.url)
    fireEvent(video(), new Event('ended'))
    expect(video().getAttribute('src')).toBe(idle.url)
  })
})
