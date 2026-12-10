// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { confirmDialog, mount, openDialog, where } from './bounty-mount'
import { ADMIN, bounty, delivery, POSTER, TAKER, world, type Dispute } from './bounty-world'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const rejects = (calls: { method: string; path: string }[]) => calls.filter((call) => call.method === 'POST' && call.path.endsWith('/reject'))

describe('marking a delivery as not suitable', () => {
  it('asks for a reason and sends nothing without one', async () => {
    const w = world({ bounties: { b1: bounty({ takers: [TAKER.id] }) }, deliveries: { b1: [delivery()] } })
    mount('/bounties/b1/deliveries/d1', w)
    fireEvent.click(await screen.findByRole('button', { name: /不合适/ }))
    await confirmDialog()
    expect(rejects(w.calls)).toHaveLength(0)
    expect(openDialog()).not.toBeNull()

    fireEvent.change(within(openDialog()!).getByRole('textbox'), { target: { value: '颜色不对' } })
    await confirmDialog()
    await waitFor(() => expect(rejects(w.calls)).toHaveLength(1))
    expect(w.calls.find((call) => call.path.endsWith('/reject'))?.body).toEqual({ reason: '颜色不对' })
    await waitFor(() => expect(screen.queryByRole('button', { name: /不合适/ })).toBeNull())
  })
})

const raised = (role: 'poster' | 'taker'): Dispute => ({
  id: 'q1', bountyId: 'b1', deliveryId: 'd1', openedBy: { ...(role === 'poster' ? POSTER : TAKER), role },
  statements: [{ by: role === 'poster' ? POSTER : TAKER, role, text: '颜色不对', at: '2026-12-10T10:00:00.000Z' }],
  status: 'open', openedAt: '2026-12-10T10:00:00.000Z', resolvedAt: null, resolution: null,
})

describe('platform intervention', () => {
  it('moves the bounty to the in-intervention state and leaves no other action', async () => {
    const w = world({
      viewer: { ...TAKER, role: 'member' },
      bounties: { b1: bounty({ takers: [TAKER.id] }) },
      deliveries: { b1: [delivery({ status: 'rejected', rejectedReason: '颜色不对' })] },
    })
    const delivered = mount('/bounties/b1/deliveries/d1', w)
    fireEvent.click(await screen.findByRole('link', { name: /介入/ }))
    await waitFor(() => expect(where()).toMatch(/^\/bounties\/b1\/dispute/))
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: '按描述做的' } })
    fireEvent.click(screen.getByRole('button', { name: /提交|申请/ }))
    await confirmDialog()
    await waitFor(() => expect(where()).toBe('/bounties/b1'))
    expect(w.calls.find((call) => call.path === '/api/bounties/b1/deliveries/d1/dispute')?.body).toEqual({ statement: '按描述做的' })

    expect(await screen.findByRole('region', { name: /介入/ })).toBeTruthy()
    expect(screen.queryByRole('group', { name: /操作/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /接单|取消|交给/ })).toBeNull()
    delivered.unmount()
  })

  it('shows both sides and lets only the other side add one line', async () => {
    const mine = world({
      viewer: { ...TAKER, role: 'member' },
      bounties: { b1: bounty({ status: 'disputed', takers: [TAKER.id], dispute: raised('poster') }) },
      deliveries: { b1: [delivery({ status: 'rejected' })] },
    })
    const first = mount('/bounties/b1/dispute', mine)
    await screen.findByText('颜色不对')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '按描述做的' } })
    fireEvent.click(screen.getByRole('button', { name: /提交|补充/ }))
    await confirmDialog()
    await waitFor(() => expect(mine.calls.some((call) => call.path === '/api/bounties/b1/dispute/statement')).toBe(true))
    first.unmount()

    const opener = world({
      bounties: { b1: bounty({ status: 'disputed', takers: [TAKER.id], dispute: raised('poster') }) },
      deliveries: { b1: [delivery({ status: 'rejected' })] },
    })
    mount('/bounties/b1/dispute', opener)
    await screen.findByText('颜色不对')
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})

describe('the admin ruling', () => {
  it('rules once and then shows the outcome instead of the form', async () => {
    const w = world({
      viewer: { ...ADMIN, role: 'admin' },
      bounties: { b1: bounty({ status: 'disputed', takers: [TAKER.id], dispute: raised('poster') }) },
      deliveries: { b1: [delivery({ status: 'rejected' })] },
    })
    mount('/admin/bounties/b1', w)
    fireEvent.click(await screen.findByRole('radio', { name: /接单人/ }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '按描述做了' } })
    fireEvent.click(screen.getByRole('button', { name: /裁定/ }))
    await confirmDialog()

    const result = await screen.findByRole('region', { name: /结果/ })
    expect(w.calls.find((call) => call.path === '/api/admin/bounties/b1/resolve')?.body).toEqual({ outcome: 'taker', note: '按描述做了' })
    expect(within(result).getByText(/80/)).toBeTruthy()
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it('lists the bounties waiting for a ruling', async () => {
    const w = world({
      viewer: { ...ADMIN, role: 'admin' },
      bounties: { b1: bounty({ status: 'disputed', dispute: raised('poster') }), b2: bounty({ id: 'b2' }) },
    })
    mount('/admin/bounties', w)
    const link = await screen.findByRole('link', { name: /骑车的猫/ })
    expect(link.getAttribute('href')).toBe('/admin/bounties/b1')
    expect(document.querySelector('a[href="/admin/bounties/b2"]')).toBeNull()
  })
})
