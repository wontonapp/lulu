// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { confirmDialog, mount, where } from './bounty-mount'
import { bounty, delivery, OTHER, POSTER, TAKER, world, type World } from './bounty-world'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const posts = (w: World, suffix: string) => w.calls.filter((call) => call.method === 'POST' && call.path.endsWith(suffix))

describe('an ended bounty', () => {
  it('lists who got how much, and nothing of the kind while it is still open', async () => {
    const payouts = [{ to: TAKER, amount: 64, reason: 'best' as const }, { to: OTHER, amount: 11, reason: 'participation' as const }, { to: 'poster' as const, amount: 5, reason: 'refund' as const }]
    const ended = world({ bounties: { b1: bounty({ status: 'settled', takers: [TAKER.id, OTHER.id], payouts }) }, deliveries: { b1: [delivery({ status: 'paid', best: true })] } })
    const first = mount('/bounties/b1', ended)
    const result = await screen.findByRole('region', { name: /结果/ })
    for (const amount of ['64', '11', '5']) expect(within(result).getByText(new RegExp(`(^|\\D)${amount}(\\D|$)`))).toBeTruthy()
    expect(within(result).getAllByRole('listitem')).toHaveLength(3)
    first.unmount()

    const live = world({ bounties: { b1: bounty({ takers: [TAKER.id] }) }, deliveries: { b1: [delivery()] } })
    mount('/bounties/b1', live)
    await screen.findByRole('heading', { name: /骑车的猫/ })
    expect(screen.queryByRole('region', { name: /结果/ })).toBeNull()
  })
})

describe('post, take, work, deliver, pay', () => {
  it('runs the whole bounty from two accounts', async () => {
    const w = world()

    // The poster publishes; the confirm dialog is where the escrow is agreed.
    const first = mount('/bounties/new', w)
    fireEvent.change(await screen.findByLabelText(/标题/), { target: { value: '画一只骑车的猫' } })
    fireEvent.change(screen.getByLabelText(/描述/), { target: { value: '要透明背景' } })
    fireEvent.change(screen.getByLabelText(/赏金/), { target: { value: '80' } })
    fireEvent.click(screen.getByRole('button', { name: /发布/ }))
    await confirmDialog()
    await waitFor(() => expect(where()).toBe('/bounties/b1'))
    expect(w.calls.find((call) => call.method === 'POST' && call.path === '/api/bounties')?.body).toMatchObject({ title: '画一只骑车的猫', description: '要透明背景', reward: 80, days: 7 })
    first.unmount()

    // The taker takes it and hands the work to their own lulu.
    w.viewer = { ...TAKER, role: 'member' }
    const second = mount('/bounties/b1', w)
    fireEvent.click(await screen.findByRole('button', { name: /接单/ }))
    await confirmDialog()
    fireEvent.click(await screen.findByRole('button', { name: /交给/ }))
    await waitFor(() => expect(where()).toBe('/t/t_b1'))
    expect(posts(w, '/take')).toHaveLength(1)
    expect(posts(w, '/work')).toHaveLength(1)
    second.unmount()

    // The delivery picks two of their own outputs.
    const third = mount('/bounties/b1/deliver', w)
    fireEvent.click(await screen.findByRole('checkbox', { name: /cat\.png/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /第 3 版/ }))
    fireEvent.click(screen.getByRole('button', { name: /交付/ }))
    await confirmDialog()
    await waitFor(() => expect(where()).toBe('/bounties/b1'))
    expect(posts(w, '/deliveries')[0]?.body).toMatchObject({ items: [{ kind: 'file', ref: 'deliverable:1' }, { kind: 'page_version', ref: 'pg1@3' }] })
    third.unmount()

    // The poster previews the delivery and pays it.
    w.viewer = { ...POSTER, role: 'member' }
    mount('/bounties/b1/deliveries/d1', w)
    fireEvent.click(await screen.findByRole('button', { name: /最好/ }))
    await confirmDialog()
    const result = await screen.findByRole('region', { name: /结果/ })
    expect(posts(w, '/settle')[0]?.body).toEqual({ deliveryId: 'd1' })
    expect(within(result).getByText(/80/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /最好/ })).toBeNull()
  })

  it('names the cause when the escrow cannot be paid and stays on the form', async () => {
    const w = world({ fail: { 'POST /api/bounties': [409, 'insufficient_credits'] } })
    mount('/bounties/new', w)
    fireEvent.change(await screen.findByLabelText(/标题/), { target: { value: '画猫' } })
    fireEvent.change(screen.getByLabelText(/描述/), { target: { value: '细节' } })
    fireEvent.change(screen.getByLabelText(/赏金/), { target: { value: '9999' } })
    fireEvent.click(screen.getByRole('button', { name: /发布/ }))
    await confirmDialog()
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(where()).toBe('/bounties/new')
  })

  it('lets the poster cancel only while nobody has taken it', async () => {
    const w = world({ bounties: { b1: bounty() } })
    const open = mount('/bounties/b1', w)
    fireEvent.click(await screen.findByRole('button', { name: /取消/ }))
    await confirmDialog()
    await waitFor(() => expect(posts(w, '/cancel')).toHaveLength(1))
    open.unmount()

    const taken = world({ bounties: { b1: bounty({ takers: [TAKER.id] }) } })
    mount('/bounties/b1', taken)
    await screen.findByRole('heading', { name: /骑车的猫/ })
    expect(screen.queryByRole('button', { name: /取消/ })).toBeNull()
  })

  it('shows the way back to the task once the work has been handed over', async () => {
    const w = world({ viewer: { ...TAKER, role: 'member' }, bounties: { b1: bounty({ takers: [TAKER.id], workedTaskId: { [TAKER.id]: 't_old' } }) } })
    mount('/bounties/b1', w)
    const link = await screen.findByRole('link', { name: /任务/ })
    expect(link.getAttribute('href')).toBe('/t/t_old')
    expect(screen.queryByRole('button', { name: /交给/ })).toBeNull()
  })

  it('keeps other takers from the delivered content', async () => {
    const rows = { b1: bounty({ takers: [TAKER.id, OTHER.id] }) }
    const handed = { b1: [delivery()] }

    const bystander = world({ viewer: { ...OTHER, role: 'member' }, bounties: rows, deliveries: handed })
    const hidden = mount('/bounties/b1', bystander)
    await screen.findByText(/小林/)
    expect(document.querySelector('a[href$="/deliveries/d1"]')).toBeNull()
    hidden.unmount()

    const poster = world({ bounties: rows, deliveries: handed })
    mount('/bounties/b1', poster)
    await screen.findByText(/小林/)
    await waitFor(() => expect(document.querySelector('a[href$="/deliveries/d1"]')).not.toBeNull())
  })
})
