// @vitest-environment jsdom
import { render } from '@testing-library/react'
import { useRef, type ReactNode } from 'react'
import type * as Assistant from '@assistant-ui/react'
import type { TextMessagePartProps } from '@assistant-ui/react'
import { beforeAll, expect, it, vi } from 'vitest'

import { setCacheOwner } from '@/lib/query-cache'

vi.mock('@assistant-ui/react', async (importOriginal) => ({
  ...(await importOriginal<typeof Assistant>()),
  useAuiState: (select: (state: unknown) => unknown) => select({ message: { id: 'm1', metadata: { custom: { seq: 6 } } } }),
}))
vi.mock('./read-water/settings', () => ({ useWaterEnabled: () => true }))

import { MarkdownText } from './message-rows'
import { ReadWater } from './read-water'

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

function Chat({ children }: { children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null)
  return (
    <div ref={viewport} data-conversation>
      <span data-unread-anchor="a" />
      <ReadWater viewport={viewport} firstUnreadSeq={5} ready maxSeq={9} resetKey="r" enabled onSeen={() => undefined}>
        {children}
      </ReadWater>
    </div>
  )
}

it('gives every text part of one message its own water key', () => {
  const status = { type: 'complete' } as TextMessagePartProps['status']
  const { container } = render(
    <Chat>
      <MarkdownText type="text" text="第一段" status={status} />
      <MarkdownText type="text" text="第二段" status={status} />
    </Chat>,
  )
  const keys = [...container.querySelectorAll('[data-tint-key]')].map((node) => node.getAttribute('data-tint-key'))
  expect(keys).toHaveLength(2)
  expect(new Set(keys).size).toBe(2)
  expect(keys.every((key) => key?.startsWith('m1:'))).toBe(true)
})
