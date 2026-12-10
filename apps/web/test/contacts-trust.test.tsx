// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ContactView } from '@cellar/shared'

import { PersonRow } from '../src/features/friends/contacts-page'

afterEach(cleanup)
beforeEach(() => {
  globalThis.ResizeObserver = class { observe(): void {} unobserve(): void {} disconnect(): void {} } as unknown as typeof ResizeObserver
})

const contact: ContactView = {
  userId: 'u2', name: '林', username: 'lin', image: null, status: 'accepted', starred: false, trusted: false,
  dmId: null, dmTaskId: null, lastMessage: null, unread: 0, updatedAt: new Date().toISOString(),
}

it('offers trust from the friend row menu', async () => {
  const trust = vi.fn()
  render(<PersonRow contact={contact} onOpen={() => undefined} onStar={() => undefined} onTrust={trust} onRemove={() => undefined} />)
  fireEvent.pointerDown(screen.getByLabelText('更多，林'), { button: 0, ctrlKey: false, pointerType: 'mouse' })
  fireEvent.click(await screen.findByRole('menuitem', { name: '信任这个好友' }))
  expect(trust).toHaveBeenCalled()
})

it('marks an already trusted friend', () => {
  render(<PersonRow contact={{ ...contact, trusted: true }} onOpen={() => undefined} onStar={() => undefined} onTrust={() => undefined} />)
  expect(screen.getByLabelText('已信任')).toBeTruthy()
})
