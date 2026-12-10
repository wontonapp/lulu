// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ page: { data: { title: '数独', shareToken: null as string | null, hadShare: true as boolean } } }))
const share = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }))
const revoke = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }))

vi.mock('../src/features/pages/data', () => ({
  usePage: () => state.page,
  usePageActions: () => ({ share, revoke }),
  shareLink: (token: string) => `https://x.test/v/${token}`,
}))

import { PageShareDialog } from '../src/features/pages/page-share-dialog'

const view = (open: boolean, rerender: () => void) => {
  rerender()
  return open
}

beforeEach(() => {
  state.page = { data: { title: '数独', shareToken: null, hadShare: true } }
  share.mutate.mockClear()
  revoke.mutate.mockClear()
})
afterEach(cleanup)

describe('the share dialog', () => {
  it('mints the first link on open', () => {
    state.page.data.hadShare = false
    render(<PageShareDialog pageId="p1" open onOpenChange={() => undefined} />)
    expect(share.mutate).toHaveBeenCalledTimes(1)
  })

  it('shows the existing link', () => {
    state.page.data.shareToken = 'abc'
    render(<PageShareDialog pageId="p1" open onOpenChange={() => undefined} />)
    expect(screen.getByDisplayValue(/\/v\/abc/)).toBeTruthy()
    expect(share.mutate).not.toHaveBeenCalled()
  })

  it('stays closed after revoking, also after the dialog is reopened', () => {
    state.page.data.shareToken = 'old'
    const { rerender } = render(<PageShareDialog pageId="p1" open onOpenChange={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: '关闭分享' }))
    expect(revoke.mutate).toHaveBeenCalledTimes(1)

    // The refetch lands: the token is gone while the dialog is still open.
    state.page.data = { title: '数独', shareToken: null, hadShare: true }
    expect(view(true, () => rerender(<PageShareDialog pageId="p1" open onOpenChange={() => undefined} />))).toBe(true)
    expect(share.mutate).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '创建分享链接' })).toBeTruthy()

    // Closed and opened again: still no automatic link.
    rerender(<PageShareDialog pageId="p1" open={false} onOpenChange={() => undefined} />)
    rerender(<PageShareDialog pageId="p1" open onOpenChange={() => undefined} />)
    expect(share.mutate).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '创建分享链接' }))
    expect(share.mutate).toHaveBeenCalledTimes(1)
  })
})
