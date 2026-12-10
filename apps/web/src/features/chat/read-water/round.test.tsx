// @vitest-environment jsdom
import { render } from '@testing-library/react'
import { useRef, type ReactNode } from 'react'
import { beforeAll, expect, it, vi } from 'vitest'

import { setCacheOwner } from '@/lib/query-cache'

import { RoundBlock } from '@/features/agents/round'
import type { Round } from '@/features/agents/model'
import { ReadWater } from './components'

const flags = vi.hoisted(() => ({ on: true }))
vi.mock('./settings', () => ({ useWaterEnabled: () => flags.on }))
beforeAll(() => {
  setCacheOwner('u1', true)
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia
  globalThis.IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): IntersectionObserverEntry[] {
      return []
    }
  } as unknown as typeof IntersectionObserver
})

const round = (bubbles: Round['bubbles']): Round => ({ id: 'r1', seq: 7, user: null, process: null, status: 'done', bubbles, tasks: [] })

function Scope({ firstUnread, children }: { firstUnread: number; children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null)
  return (
    <div ref={viewport}>
      <ReadWater viewport={viewport} firstUnreadSeq={firstUnread} ready maxSeq={9} resetKey="r" enabled onSeen={() => undefined}>
        {children}
      </ReadWater>
    </div>
  )
}

it('only text bubbles carry the water, a card row carries it instead', () => {
  const { container } = render(
    <Scope firstUnread={6}>
      <RoundBlock round={round([{ kind: 'text', text: 'hello' }, { kind: 'file', path: '/a.txt', name: 'a.txt', size: 3, mime: 'text/plain' }])} live={false} />
    </Scope>,
  )
  const text = container.querySelector('[data-tint-key="r1-0-0"]')
  expect(text?.getAttribute('data-tint-seq')).toBe('7')
  expect(text?.hasAttribute('data-read-tint-layer')).toBe(false)

  const card = container.querySelector('[data-tint-key="r1-1"]')
  expect(card?.getAttribute('data-tint-seq')).toBe('7')
  expect(card?.getAttribute('data-read-tint-layer')).toBe('over')
  expect(card?.hasAttribute('data-read-tint-bare')).toBe(true)
})

it('leaves a read round unmarked', () => {
  const { container } = render(
    <Scope firstUnread={8}>
      <RoundBlock round={round([{ kind: 'text', text: 'hello' }])} live={false} />
    </Scope>,
  )
  expect(container.querySelector('[data-tint-key]')).toBeNull()
})

it('wraps a card in the width container even with the water off', () => {
  flags.on = false
  const { container } = render(
    <Scope firstUnread={6}>
      <RoundBlock round={round([{ kind: 'file', path: '/a.txt', name: 'a.txt', size: 3, mime: 'text/plain' }])} live={false} />
    </Scope>,
  )
  expect(container.querySelector('[data-tint-key]')).toBeNull()
  const card = container.querySelector('.min-w-0')
  expect(card?.parentElement?.className).toContain('w-full')
  flags.on = true
})
