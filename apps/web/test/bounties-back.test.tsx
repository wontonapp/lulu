// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mount, where } from './bounty-mount'
import { ADMIN, bounty, delivery, world } from './bounty-world'
import { findBack } from './find'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// A page opened by its address has no earlier page of ours behind it.
const LANDINGS: [string, string][] = [
  ['/bounties', '/me'],
  ['/bounties/new', '/bounties'],
  ['/bounties/b1', '/bounties'],
  ['/bounties/b1/deliver', '/bounties/b1'],
  ['/bounties/b1/deliveries/d1', '/bounties/b1'],
  ['/bounties/b1/dispute', '/bounties/b1'],
  ['/admin/bounties', '/me'],
  ['/admin/bounties/b1', '/admin/bounties'],
]

describe('back from a bounty page', () => {
  it.each(LANDINGS)('%s steps up to %s when nothing of ours is behind it', async (from, to) => {
    window.history.replaceState(null, '', from)
    mount(from, world({ viewer: { ...ADMIN, role: 'admin' }, bounties: { b1: bounty({ takers: [ADMIN.id] }) }, deliveries: { b1: [delivery()] } }))
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe(to))
  })
})
