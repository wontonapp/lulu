// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { Thread } from '../src/features/chat/thread'
import { TaskContext, type TaskContextValue } from '../src/features/chat/task-context'
import { picksBlock, pickLabel, type PreviewPick } from '../src/lib/pick'
import { EMPTY_VIEW } from '../src/lib/task-view'

const context = {
  taskId: 't1',
  view: EMPTY_VIEW,
  replaying: false,
  running: false,
  projectId: null,
  canSaveToProject: false,
  openSurface: () => undefined,
  answer: async () => undefined,
  mintPreview: async () => false,
  saveToProject: async () => undefined,
  toMain: async () => undefined,
  canToMain: false,
  retryDelivery: async () => undefined,
  install: async () => 'ok',
  pet: null,
} as TaskContextValue

let account = 'u1'
type Props = Partial<Parameters<typeof Thread>[0]>

function media(mobile: boolean, coarse = false): void {
  window.matchMedia = ((query: string) => ({ matches: (mobile && query.includes('max-width')) || (coarse && query.includes('coarse')), media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
}

function tree(props: Props = {}) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <TaskContext.Provider value={context}>
          <Thread messages={[]} working={false} placeholder="说点什么" draftKey="side-a" onSend={vi.fn(async () => undefined)} {...props} />
        </TaskContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  )
}


/** True once some value in sessionStorage holds the text: the draft was saved, so the account is known. */
function stored(text: string): boolean {
  for (let i = 0; i < sessionStorage.length; i += 1) {
    if (sessionStorage.getItem(sessionStorage.key(i)!)?.includes(text)) return true
  }
  return false
}

/** A bubble made before the account arrives is dropped with the old pending list, so wait for it. */
async function accountReady(box: HTMLTextAreaElement): Promise<void> {
  fireEvent.change(box, { target: { value: 'zq-ready' } })
  await waitFor(() => expect(stored('zq-ready')).toBe(true))
  fireEvent.change(box, { target: { value: '' } })
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const input = async () => (await screen.findByRole('textbox')) as HTMLTextAreaElement

beforeEach(() => {
  account = 'u1'
  sessionStorage.clear()
  URL.createObjectURL ??= () => ''
  URL.revokeObjectURL ??= () => undefined
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ user: { id: account, username: account, role: 'member' } }), { status: 200, headers: { 'content-type': 'application/json' } }))))
  media(false)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('side chat and task input', () => {
  it('on a computer the box has the cursor when the page opens; on a phone or a touch screen it does not', async () => {
    const desktop = render(tree())
    await waitFor(async () => expect(document.activeElement).toBe(await input()))
    desktop.unmount()
    media(true)
    render(tree())
    const phone = await input()
    await wait(30)
    expect(document.activeElement).not.toBe(phone)
  })

  it('an unsent line is still there after leaving and coming back, and another account never sees it', async () => {
    const first = render(tree())
    fireEvent.change(await input(), { target: { value: '旁聊里写了一半' } })
    await waitFor(() => expect(stored('旁聊里写了一半')).toBe(true))
    first.unmount()

    const again = render(tree())
    await waitFor(async () => expect((await input()).value).toBe('旁聊里写了一半'))
    again.unmount()

    account = 'u2'
    render(tree())
    const other = await input()
    for (let i = 0; i < 6; i += 1) {
      expect(other.value).toBe('')
      await wait(20)
    }
  })

  it('a picked selection alone is sent as a line with its own words, and the bubble is not empty', async () => {
    const onSend = vi.fn(() => new Promise<undefined>(() => undefined))
    render(tree({ onSend, composerPicks: [{ key: 'a', label: '标题', onRemove: () => undefined }], composeText: (text: string) => `${text || '改一下选中的地方'}\n\n【选中】标题` }))
    await accountReady(await input())
    fireEvent.click(await screen.findByRole('button', { name: '发送' }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect((onSend.mock.calls[0] as unknown as [string])[0]).toMatch(/选中的地方/)
    expect(await screen.findByText(/选中的地方/)).toBeTruthy()
  })

  it('the file a template asks for travels with the line and shows in the bubble', async () => {
    const onSend = vi.fn(() => new Promise<undefined>(() => undefined))
    render(tree({ onSend, slot: '数据表', slotFiles: [new File(['x'], 'd.csv')] }))
    await accountReady(await input())
    fireEvent.click(await screen.findByRole('button', { name: '发送' }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect((onSend.mock.calls[0] as unknown as [string, File[]])[1].map((file) => file.name)).toEqual(['d.csv'])
    const bubble = await waitFor(() => {
      const found = document.querySelector('[data-pending]')
      if (!found) throw new Error('no bubble yet')
      return found
    })
    // The tile splits the name from its extension.
    expect(bubble.textContent).toMatch(/d\W*csv/)
  })

  it('a file picked with the paperclip shows even while a template slot is open', async () => {
    const { container } = render(tree({ slot: '数据表', slotFiles: [] }))
    await input()
    fireEvent.change(container.querySelector('input[type="file"][multiple]')!, { target: { files: [new File(['x'], 'a.txt')] } })
    expect(await screen.findByRole('button', { name: /移除 a\.txt/ })).toBeTruthy()
  })

  it('a line sent with a picked element shows the words and a chip in the bubble, never the machine block', async () => {
    const pick: PreviewPick = { pageId: 'p1', path: 'index.html', selector: 'button.buy', tag: 'button', id: '', classes: ['buy'], text: '立即购买', html: '<button class="buy">立即购买</button>', truncated: false, rect: { x: 1, y: 2, width: 3, height: 4 }, viewport: { width: 390, height: 800 } }
    const onSend = vi.fn(() => new Promise<undefined>(() => undefined))
    render(tree({ onSend, composerPicks: [{ key: 'a', label: pickLabel(pick), onRemove: () => undefined }], composeText: (text: string) => `${text || '改一下选中的地方'}\n\n${picksBlock([pick])}` }))
    await accountReady(await input())
    fireEvent.click(await screen.findByRole('button', { name: '发送' }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    // A retry must resend the whole line, block included.
    expect((onSend.mock.calls[0] as unknown as [string])[0]).toContain('zing-picks')
    const bubble = (await waitFor(() => {
      const found = document.querySelector('[data-pending]')
      if (!found) throw new Error('no bubble yet')
      return found
    })) as HTMLElement
    expect(bubble.textContent).not.toContain('zing-picks')
    expect(within(bubble).getByText(/选中的地方/)).toBeTruthy()
    expect(within(bubble).getByText(pickLabel(pick))).toBeTruthy()
  })

  it('retrying a failed line sends the same words, picks and template file again', async () => {
    const pick: PreviewPick = { pageId: 'p1', path: 'index.html', selector: 'button.buy', tag: 'button', id: '', classes: ['buy'], text: '立即购买', html: '', truncated: false, rect: { x: 1, y: 2, width: 3, height: 4 }, viewport: { width: 390, height: 800 } }
    const onSend = vi.fn<(text: string, files: File[]) => Promise<undefined>>()
    onSend.mockRejectedValueOnce(new Error('boom'))
    onSend.mockResolvedValue(undefined)
    render(tree({ onSend, slot: '数据表', slotFiles: [new File(['x'], 'd.csv')], composerPicks: [{ key: 'a', label: pickLabel(pick), onRemove: () => undefined }], composeText: (text: string) => `${text || '改一下选中的地方'}\n\n${picksBlock([pick])}` }))
    await accountReady(await input())
    fireEvent.click(await screen.findByRole('button', { name: '发送' }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    fireEvent.keyDown(await screen.findByRole('button', { name: /没发出去/ }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: /重新发送/ }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2))
    const calls = onSend.mock.calls as unknown as [string, File[]][]
    expect(calls[1]?.[0]).toBe(calls[0]?.[0])
    expect(calls[1]?.[1].map((file) => file.name)).toEqual(['d.csv'])
  })
})
