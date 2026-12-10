// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { confirmDialog, mount } from './bounty-mount'
import { ADMIN, bounty, delivery, OTHER, POSTER, TAKER, world, type Dispute } from './bounty-world'

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const raised: Dispute = {
  id: 'q1', bountyId: 'b1', deliveryId: 'd1', openedBy: { ...POSTER, role: 'poster' },
  statements: [{ by: POSTER, role: 'poster', text: '颜色不对', at: '2026-12-10T10:00:00.000Z' }],
  status: 'open', openedAt: '2026-12-10T10:00:00.000Z', resolvedAt: null, resolution: null,
}
const one = (item: { id: string; name: string; mime: string; kind?: string }) => delivery({ items: [{ bytes: 100, kind: 'file', ...item }] })
const calls = (w: { calls: { method: string; path: string }[] }, suffix: string) => w.calls.filter((call) => call.method === 'GET' && call.path.split('?')[0]!.endsWith(suffix))

describe('who may add to an intervention', () => {
  it('keeps a taker who is not the one under intervention from the extra line', async () => {
    const w = world({
      viewer: { ...OTHER, role: 'member' },
      bounties: { b1: bounty({ status: 'disputed', takers: [TAKER.id, OTHER.id], dispute: raised }) },
      deliveries: { b1: [delivery({ status: 'rejected' })] },
    })
    const detail = mount('/bounties/b1', w)
    await screen.findByRole('region', { name: /介入/ })
    await waitFor(() => expect(w.calls.some((call) => call.path.startsWith('/api/bounties/b1/deliveries'))).toBe(true))
    expect(screen.queryByRole('link', { name: /补充/ })).toBeNull()
    detail.unmount()

    mount('/bounties/b1/dispute', w)
    await screen.findByText('颜色不对')
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})

describe('previews', () => {
  it('pages a document to its last page and stops there', async () => {
    const w = world({ viewer: { ...POSTER, role: 'member' }, bounties: { b1: bounty({ takers: [TAKER.id] }) }, deliveries: { b1: [one({ id: 'di9', name: '报告.docx', mime: DOCX })] } })
    mount('/bounties/b1/deliveries/d1', w)
    const next = await screen.findByRole('button', { name: /下一页/ })
    await waitFor(() => expect(w.requested.length).toBeGreaterThan(0))
    for (let step = 0; step < 4; step += 1) {
      const button = screen.getByRole('button', { name: /下一页/ })
      if ((button as HTMLButtonElement).disabled) break
      fireEvent.click(button)
      await waitFor(() => expect(w.requested.length).toBeGreaterThan(step + 1))
    }
    await waitFor(() => expect((screen.getByRole('button', { name: /下一页/ }) as HTMLButtonElement).disabled).toBe(true))
    expect(next).toBeTruthy()
    const pages = w.requested.map((path) => Number(new URL(path, 'http://x').searchParams.get('page') ?? 1))
    expect(Math.max(...pages)).toBe(3)
  })

  it('shows a PDF the browser way, not as a picture', async () => {
    const w = world({
      viewer: { ...TAKER, role: 'member' },
      bounties: { b1: bounty({ takers: [TAKER.id], workedTaskId: { [TAKER.id]: 't1' } }) },
      sources: [{ kind: 'file', ref: 'deliverable:9', name: 'doc.pdf', mime: 'application/pdf', bytes: 1000, createdAt: '2026-12-10T09:00:00.000Z', group: 'task' }],
      sourcePreview: { previewUrl: '/api/deliverables/id/9/preview', mime: 'application/pdf' },
    })
    mount('/bounties/b1/deliver', w)
    fireEvent.click(await screen.findByRole('button', { name: /预览/ }))
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull())
    expect(document.querySelector('img')).toBeNull()
  })

  it('reads a text file in place instead of handing it to a download frame', async () => {
    const w = world({
      viewer: { ...POSTER, role: 'member' },
      bounties: { b1: bounty({ takers: [TAKER.id] }) },
      deliveries: { b1: [one({ id: 'di8', name: '说明.md', mime: 'text/markdown' })] },
      texts: { di8: '# 交付说明正文' },
    })
    mount('/bounties/b1/deliveries/d1', w)
    await screen.findByText(/交付说明正文/)
    expect(document.querySelector('iframe')).toBeNull()
  })

  it('asks for a picture once more when it fails, then offers a manual refresh', async () => {
    const w = world({ viewer: { ...TAKER, role: 'member' }, bounties: { b1: bounty({ takers: [TAKER.id], workedTaskId: { [TAKER.id]: 't1' } }) } })
    mount('/bounties/b1/deliver', w)
    fireEvent.click((await screen.findAllByRole('button', { name: /预览/ }))[0]!)
    const seen = (): number => calls(w, '/sources/preview').length
    fireEvent.error(await waitFor(() => { const img = document.querySelector('img'); if (!img) throw new Error('no picture'); return img }))
    await waitFor(() => expect(seen()).toBe(2))
    fireEvent.error(await waitFor(() => { const img = document.querySelector('img'); if (!img) throw new Error('no picture'); return img }))
    fireEvent.click(await screen.findByRole('button', { name: /刷新/ }))
    await waitFor(() => expect(seen()).toBe(3))
  })
})

describe('the admin who is a party', () => {
  it('cannot rule on their own bounty and is told why', async () => {
    const w = world({
      viewer: { ...ADMIN, role: 'admin' },
      bounties: { b1: bounty({ poster: ADMIN, status: 'disputed', takers: [TAKER.id], dispute: raised }) },
      deliveries: { b1: [delivery({ status: 'rejected' })] },
    })
    mount('/admin/bounties/b1', w)
    expect(await screen.findByRole('note')).toBeTruthy()
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByRole('button', { name: /裁定/ })).toBeNull()
  })

  it('pages through the list waiting for a ruling', async () => {
    const w = world({
      viewer: { ...ADMIN, role: 'admin' },
      pageSize: 1,
      bounties: { b1: bounty({ status: 'disputed', dispute: raised }), b2: bounty({ id: 'b2', title: '第二单', status: 'disputed', dispute: { ...raised, bountyId: 'b2' } }) },
    })
    mount('/admin/bounties', w)
    await screen.findByRole('link', { name: /骑车的猫/ })
    expect(screen.queryByRole('link', { name: /第二单/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /更多/ }))
    expect(await screen.findByRole('link', { name: /第二单/ })).toBeTruthy()
  })
})

describe('after a ruling', () => {
  it('shows the result to the poster and the taker as well', async () => {
    const w = world({
      viewer: { ...ADMIN, role: 'admin' },
      bounties: { b1: bounty({ status: 'disputed', takers: [TAKER.id], dispute: raised }) },
      deliveries: { b1: [delivery({ status: 'rejected' })] },
    })
    const ruling = mount('/admin/bounties/b1', w)
    fireEvent.click(await screen.findByRole('radio', { name: /接单人/ }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '按描述做了' } })
    fireEvent.click(screen.getByRole('button', { name: /裁定/ }))
    await confirmDialog()
    await screen.findByRole('region', { name: /结果/ })
    ruling.unmount()

    for (const side of [POSTER, TAKER]) {
      w.viewer = { ...side, role: 'member' }
      const page = mount('/bounties/b1', w)
      const result = await screen.findByRole('region', { name: /结果/ })
      expect(within(result).getAllByRole('listitem').length).toBeGreaterThan(0)
      page.unmount()
    }
  })
})

describe('what the detail and delivery pages offer', () => {
  it('draws no empty result card for an ended bounty that paid nobody', async () => {
    const w = world({ bounties: { b1: bounty({ status: 'cancelled', payouts: [] }) } })
    mount('/bounties/b1', w)
    await screen.findByRole('heading', { name: /骑车的猫/ })
    expect(screen.queryByRole('region', { name: /结果/ })).toBeNull()
  })

  it('lets the poster download any delivery that was paid a share, not only the best', async () => {
    const w = world({ bounties: { b1: bounty({ status: 'settled', takers: [TAKER.id] }) }, deliveries: { b1: [delivery({ status: 'submitted' })] } })
    mount('/bounties/b1/deliveries/d1', w)
    expect(await screen.findByRole('button', { name: /下载/ })).toBeTruthy()
  })

  it('offers no work after the deadline has passed', async () => {
    const past = '2026-12-01T00:00:00.000Z'
    const taker = world({ viewer: { ...TAKER, role: 'member' }, bounties: { b1: bounty({ deadlineAt: past, takers: [TAKER.id] }) } })
    const first = mount('/bounties/b1', taker)
    await screen.findByRole('heading', { name: /骑车的猫/ })
    expect(screen.queryByRole('button', { name: /交给/ })).toBeNull()
    expect(screen.queryByRole('link', { name: /^交付$/ })).toBeNull()
    first.unmount()

    const poster = world({ bounties: { b1: bounty({ deadlineAt: past }) } })
    mount('/bounties/b1', poster)
    await screen.findByRole('heading', { name: /骑车的猫/ })
    expect(screen.queryByRole('button', { name: /取消/ })).toBeNull()
  })

  it('does not open the delivery form on a bounty that is no longer open', async () => {
    const w = world({ viewer: { ...TAKER, role: 'member' }, bounties: { b1: bounty({ status: 'settled', takers: [TAKER.id] }) } })
    mount('/bounties/b1/deliver', w)
    await screen.findByRole('link', { name: /回悬赏/ })
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('finds a delivery that is not on the first page of the list', async () => {
    const w = world({ pageSize: 1, bounties: { b1: bounty({ takers: [TAKER.id, OTHER.id] }) }, deliveries: { b1: [delivery(), delivery({ id: 'd2', taker: OTHER })] } })
    mount('/bounties/b1/deliveries/d2', w)
    expect(await screen.findByRole('button', { name: /最好/ })).toBeTruthy()
  })
})

describe('second round', () => {
  it('shows an html file in place: no gateway frame, no download', async () => {
    const w = world({
      viewer: { ...POSTER, role: 'member' },
      bounties: { b1: bounty({ takers: [TAKER.id] }) },
      deliveries: { b1: [one({ id: 'di7', name: '页面.html', mime: 'text/html' })] },
      texts: { di7: '<!doctype html><body><p>hello-html</p></body>' },
    })
    mount('/bounties/b1/deliveries/d1', w)
    await waitFor(() => expect(document.querySelector('iframe[title="页面.html"]')).not.toBeNull())
    const frame = document.querySelector('iframe[title="页面.html"]')!
    expect(frame.getAttribute('src')).toBeNull()
    expect(frame.getAttribute('srcdoc')).toContain('hello-html')
    expect(w.requested.some((path) => path.includes('/items/di7'))).toBe(true)
  })

  it('does not read a second page of deliveries when nothing is being looked for', async () => {
    const w = world({ pageSize: 1, bounties: { b1: bounty({ takers: [TAKER.id, OTHER.id] }) }, deliveries: { b1: [delivery(), delivery({ id: 'd2', taker: OTHER })] } })
    mount('/bounties/b1', w)
    await screen.findByRole('button', { name: /更多/ })
    await new Promise((done) => setTimeout(done, 200))
    expect(calls(w, '/deliveries')).toHaveLength(1)
  })

  it('puts a fresh picture on screen for the retry, and counts failures from zero after one loads', async () => {
    const w = world({ viewer: { ...TAKER, role: 'member' }, bounties: { b1: bounty({ takers: [TAKER.id], workedTaskId: { [TAKER.id]: 't1' } }) } })
    mount('/bounties/b1/deliver', w)
    fireEvent.click((await screen.findAllByRole('button', { name: /预览/ }))[0]!)
    const picture = async (): Promise<Element> => waitFor(() => { const img = document.querySelector('img'); if (!img) throw new Error('no picture'); return img })
    const first = await picture()
    fireEvent.error(first)
    await waitFor(() => expect(calls(w, '/sources/preview')).toHaveLength(2))
    await waitFor(() => expect(document.querySelector('img')).not.toBe(first))
    fireEvent.load(await picture())
    fireEvent.error(await picture())
    await waitFor(() => expect(calls(w, '/sources/preview')).toHaveLength(3))
    expect(screen.queryByRole('button', { name: /刷新/ })).toBeNull()
  })

  it('stops on the last page however fast next is pressed', async () => {
    const w = world({ viewer: { ...POSTER, role: 'member' }, bounties: { b1: bounty({ takers: [TAKER.id] }) }, deliveries: { b1: [one({ id: 'di9', name: '报告.docx', mime: DOCX })] } })
    mount('/bounties/b1/deliveries/d1', w)
    const next = await screen.findByRole('button', { name: /下一页/ })
    await waitFor(() => expect((next as HTMLButtonElement).disabled).toBe(false))
    for (let step = 0; step < 6; step += 1) fireEvent.click(next)
    await waitFor(() => expect(screen.getByText(/3 \/ 3/)).toBeTruthy())
    expect(screen.queryByText(/[4-9] \/ 3/)).toBeNull()
    expect((screen.getByRole('button', { name: /下一页/ }) as HTMLButtonElement).disabled).toBe(true)
    const pages = w.requested.map((path) => Number(new URL(path, 'http://x').searchParams.get('page') ?? 1))
    expect(Math.max(...pages)).toBe(3)
  })

  it('keeps the same picture node once a retry has loaded', async () => {
    const w = world({ viewer: { ...TAKER, role: 'member' }, bounties: { b1: bounty({ takers: [TAKER.id], workedTaskId: { [TAKER.id]: 't1' } }) } })
    mount('/bounties/b1/deliver', w)
    fireEvent.click((await screen.findAllByRole('button', { name: /预览/ }))[0]!)
    const picture = async (): Promise<Element> => waitFor(() => { const img = document.querySelector('img'); if (!img) throw new Error('no picture'); return img })
    fireEvent.error(await picture())
    await waitFor(() => expect(calls(w, '/sources/preview')).toHaveLength(2))
    await waitFor(() => expect(document.querySelector('img')).not.toBeNull())
    const retried = await picture()
    fireEvent.load(retried)
    await new Promise((done) => setTimeout(done, 50))
    expect(document.querySelector('img')).toBe(retried)
  })

  it('does not ask for item previews when an admin looks back at a ruled bounty', async () => {
    const ruled: Dispute = { ...raised, status: 'resolved', resolvedAt: '2026-12-11T10:00:00.000Z', resolution: { outcome: 'taker', note: '按描述做了', by: ADMIN, at: '2026-12-11T10:00:00.000Z' } }
    const w = world({
      viewer: { ...ADMIN, role: 'admin' },
      bounties: { b1: bounty({ status: 'settled', takers: [TAKER.id], dispute: ruled, payouts: [{ to: TAKER, amount: 80, reason: 'best' }], settledAt: '2026-12-11T10:00:00.000Z' }) },
      deliveries: { b1: [delivery({ status: 'paid', best: true })] },
    })
    mount('/admin/bounties/b1', w)
    await screen.findByRole('region', { name: /结果/ })
    await new Promise((done) => setTimeout(done, 100))
    expect(calls(w, '/preview')).toHaveLength(0)
    expect(document.querySelector('[data-error-state]')).toBeNull()
  })
})
