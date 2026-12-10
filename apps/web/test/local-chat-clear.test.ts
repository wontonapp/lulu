// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it } from 'vitest'

import { clearLocalChatState, dropCache } from '../src/lib/query-cache'

afterEach(() => sessionStorage.clear())

describe('account-local chat leftovers', () => {
  it('removes every pending row and draft, not every other one', async () => {
    for (const key of ['atelier.pending.u1.dm:a', 'atelier.pending.u1.group:b', 'atelier.pending.u1.new', 'atelier.draft.u1.dm:a', 'atelier.draft.u1.side', 'other']) {
      sessionStorage.setItem(key, 'x')
    }
    clearLocalChatState()
    expect([...Array(sessionStorage.length).keys()].map((index) => sessionStorage.key(index))).toEqual(['other'])
    sessionStorage.setItem('atelier.draft.u1.dm:a', 'x')
    await dropCache(new QueryClient())
    expect(sessionStorage.getItem('atelier.draft.u1.dm:a')).toBeNull()
  })
})
