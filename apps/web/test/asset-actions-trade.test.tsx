// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AssetActions } from '../src/features/pets/asset-actions'
import { setCacheOwner } from '../src/lib/query-cache'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

let friendPets = [
  { id: 'p1', name: '小灰', portrait: null, transferable: false, reason: '初始默认猫不能转手' },
  { id: 'p2', name: '布丁', portrait: null, transferable: true, reason: null },
]

function stub(input: RequestInfo | URL): Promise<Response> {
  const url = String(input)
  if (url.endsWith('/api/contacts')) {
    return Promise.resolve(json({ contacts: [{ userId: 'u2', name: '阿布', username: 'abu', status: 'accepted' }], requests: [], outgoing: [], blockedBy: [], me: null }))
  }
  if (url.includes('/api/mint/users/abu/assets')) {
    return Promise.resolve(json({ user: { displayName: '阿布' }, pets: friendPets, potions: [] }))
  }
  return Promise.resolve(json({}))
}

beforeEach(() => {
  setCacheOwner('u1')
  vi.stubGlobal('fetch', vi.fn(stub))
  friendPets = [
    { id: 'p1', name: '小灰', portrait: null, transferable: false, reason: '初始默认猫不能转手' },
    { id: 'p2', name: '布丁', portrait: null, transferable: true, reason: null },
  ]
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AssetActions kind="pet" id="mine" name="三花" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the exchange dialog', () => {
  it('marks the picked row and explains the untransferable one in place', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: '交换' }))
    fireEvent.focus(screen.getByRole('textbox'))
    fireEvent.click(await screen.findByText('阿布'))

    await screen.findByText('初始默认猫不能转手')
    const radios = screen.getAllByRole('radio') as HTMLInputElement[]
    expect(radios[0]!.disabled).toBe(true)
    expect(radios[1]!.disabled).toBe(false)
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('阿布')

    fireEvent.click(screen.getAllByRole('radio')[1]!)
    await waitFor(() => expect((screen.getAllByRole('radio') as HTMLInputElement[])[1]!.checked).toBe(true))
    expect(screen.getAllByRole('radio')[1]!.closest('label')!.className).toContain('bg-muted')
    expect(screen.queryByText(/从好友里挑，或直接填用户名/)).toBeNull()
  })

  it('says why the button stays disabled when the friend has nothing to give', async () => {
    friendPets = [{ id: 'p1', name: '小灰', portrait: null, transferable: false, reason: '初始默认猫不能转手' }]
    mount()
    fireEvent.click(screen.getByRole('button', { name: '交换' }))
    fireEvent.focus(screen.getByRole('textbox'))
    fireEvent.click(await screen.findByText('阿布'))

    expect(await screen.findByText(/没有能换/)).toBeTruthy()
    expect((screen.getByRole('button', { name: '发起交换' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
