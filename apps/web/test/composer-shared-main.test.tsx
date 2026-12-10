// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { Conversation } from '../src/features/agents/conversation'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
let account = 'a'

function media(mobile: boolean, coarse = false): void {
  window.matchMedia = ((query: string) => ({ matches: (mobile && query.includes('max-width')) || (coarse && query.includes('coarse')), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  account = 'a'
  sent.mockClear()
  sessionStorage.clear()
  URL.createObjectURL ??= () => ''
  URL.revokeObjectURL ??= () => undefined
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.includes('/api/auth/me')) return json({ user: { id: account } })
    return json({})
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const sent = vi.fn(async () => undefined)

function tree() {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <MemoryRouter>
          <Conversation
            name="小白"
            portrait={null}
            state="idle"
            clip={null}
            rounds={[]}
            liveRoundId={null}
            running={false}
            ask={null}
            sideChats={[]}
            taskId="main1"
            onOpenPage={() => undefined}
            onAnswer={async () => undefined}
            onStop={() => undefined}
            onSend={sent}
          />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  )
}

const input = async () => (await screen.findByRole('textbox')) as HTMLTextAreaElement

/** True once some value in sessionStorage holds the text: the draft was saved, so the account is known. */
function stored(text: string): boolean {
  for (let i = 0; i < sessionStorage.length; i += 1) {
    if (sessionStorage.getItem(sessionStorage.key(i)!)?.includes(text)) return true
  }
  return false
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('main chat input', () => {
  it('on a computer the box has the cursor when the page opens; on a phone it does not', async () => {
    media(false)
    const desktop = render(tree())
    const box = await input()
    await waitFor(() => expect(document.activeElement).toBe(box))
    desktop.unmount()
    media(true)
    render(tree())
    const phone = await input()
    await wait(30)
    expect(document.activeElement).not.toBe(phone)
  })

  it('a tablet or any touch screen does not get the cursor either', async () => {
    media(false, true)
    render(tree())
    const box = await input()
    await wait(30)
    expect(document.activeElement).not.toBe(box)
  })

  it('an unsent line comes back for the same account and not for another', async () => {
    media(false)
    const first = render(tree())
    fireEvent.change(await input(), { target: { value: '周五要交的东西' } })
    await waitFor(() => expect(stored('周五要交的东西')).toBe(true))
    first.unmount()

    const again = render(tree())
    await waitFor(async () => expect((await input()).value).toBe('周五要交的东西'))
    again.unmount()

    account = 'b'
    render(tree())
    const other = await input()
    for (let i = 0; i < 6; i += 1) {
      expect(other.value).toBe('')
      await wait(20)
    }
  })

  it('a line typed before the account is known is kept and not wiped when it arrives', async () => {
    media(false)
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
      if (url.includes('/api/auth/me')) {
        await gate
        return json({ user: { id: 'a' } })
      }
      return json({})
    }))
    render(tree())
    const box = await input()
    fireEvent.change(box, { target: { value: '趁网慢先写' } })
    release()
    await waitFor(() => expect(stored('趁网慢先写')).toBe(true))
    expect(box.value).toBe('趁网慢先写')
    // Kept for the account: leaving and coming back finds it.
    cleanup()
    render(tree())
    await waitFor(async () => expect((await input()).value).toBe('趁网慢先写'))
  })

  it('a file of any kind picked with the paperclip is attached and sent', async () => {
    media(false)
    render(tree())
    await input()
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], '周报.pdf', { type: 'application/pdf' })] } })
    const send = screen.getByRole('button', { name: /发送|send/i }) as HTMLButtonElement
    await waitFor(() => expect(send.disabled).toBe(false))
    fireEvent.click(send)
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1))
    expect((sent.mock.calls[0] as unknown as [string, File[]])[1].map((file) => file.name)).toEqual(['周报.pdf'])
  })

  it('typing and sending still work when the browser refuses to store a draft', async () => {
    media(false)
    const real = { get: Storage.prototype.getItem, set: Storage.prototype.setItem, remove: Storage.prototype.removeItem }
    const refuse = (): never => { throw new DOMException('full', 'QuotaExceededError') }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) { return this === sessionStorage ? refuse() : real.get.call(this, key) })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) { return this === sessionStorage ? refuse() : real.set.call(this, key, value) })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) { return this === sessionStorage ? refuse() : real.remove.call(this, key) })
    try {
      render(tree())
      const box = await input()
      fireEvent.change(box, { target: { value: '第一句' } })
      expect(box.value).toBe('第一句')
      fireEvent.keyDown(box, { key: 'Enter' })
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(box.value).toBe(''))
      fireEvent.change(box, { target: { value: '第二句' } })
      fireEvent.keyDown(box, { key: 'Enter' })
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(2))
    } finally {
      vi.restoreAllMocks()
    }
  })
})
