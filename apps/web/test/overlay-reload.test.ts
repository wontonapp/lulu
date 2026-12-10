// @vitest-environment jsdom
import { waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'

it('steps off the entry of a full-screen view that was open before a reload', async () => {
  window.history.replaceState({ idx: 0 }, '', '/dm/d1')
  window.history.pushState({ idx: 1, overlay: 'a view of the earlier load' }, '', '/dm/d1')
  await import('../src/lib/overlay-history')
  await waitFor(() => expect(window.history.state).toEqual({ idx: 0 }))
})
