// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type View = { code: string; members: { userId: string; name: string; image: string | null; me: boolean }[]; owner: string | null; expiresAt: number; groupId: string | null; full: boolean }
 const refetch = vi.fn()
 const mutateAsync = vi.fn()
const answered = { data: undefined as View | undefined }
const polled = { data: undefined as View | undefined }

vi.mock('../src/features/groups/data', () => ({
  useFaceInput: () => ({ data: answered.data, mutate: vi.fn(), isPending: false, isError: false }),
  useFacePoll: () => ({ data: polled.data, refetch, isPending: false, isError: false }),
  useFaceEnter: () => ({ mutateAsync, isPending: false, isError: false, error: null }),
}))
vi.mock('../src/features/agents/rail-shell', () => ({ RailShell: ({ children }: { children: React.ReactNode }) => children }))

function Landed() {
  const { groupId } = useParams()
  return <p>到了 {groupId}</p>
}

beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  refetch.mockReset()
  mutateAsync.mockReset()
  answered.data = undefined
  polled.data = undefined
})
afterEach(cleanup)

const { FacePage } = await import('../src/features/groups/face-page')

describe('creating a group from a face code', () => {
  it('keeps the button quiet and says who it is waiting for while alone', async () => {
    polled.data = { code: '0314', members: [{ userId: 'u1', name: '我', image: null, me: true }], owner: null, expiresAt: Date.now() + 60_000, groupId: null, full: false }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/group/face?code=0314']}>
          <Routes>
            <Route path="/group/face" element={<FacePage />} />
            <Route path="/group/:groupId" element={<Landed />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const button = await screen.findByRole('button', { name: /等别人/ })
    expect((button as HTMLButtonElement).disabled).toBe(true)
  })

  it('follows later polls instead of the first answer', async () => {
    answered.data = { code: '0314', members: [{ userId: 'u1', name: '我', image: null, me: true }], owner: null, expiresAt: Date.now() + 60_000, groupId: null, full: false }
    polled.data = { code: '0314', members: [{ userId: 'u1', name: '我', image: null, me: true }, { userId: 'u2', name: '同事', image: null, me: false }], owner: null, expiresAt: Date.now() + 60_000, groupId: null, full: false }
    mutateAsync.mockResolvedValue({ groupId: 'g9' })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/group/face?code=0314']}>
          <Routes>
            <Route path="/group/face" element={<FacePage />} />
            <Route path="/group/:groupId" element={<Landed />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const button = await screen.findByRole('button', { name: /^建群/ })
    expect((button as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(button)
    expect(await screen.findByText('到了 g9')).toBeTruthy()
  })

  it('lists who is in, tells which one is me, and counts them on the build button', async () => {
    polled.data = { code: '0314', members: [{ userId: 'u1', name: '阿梅', image: null, me: true }, { userId: 'u2', name: '阿周', image: null, me: false }, { userId: 'u3', name: '小林', image: null, me: false }], owner: null, expiresAt: Date.now() + 60_000, groupId: null, full: false }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/group/face?code=0314']}>
          <Routes>
            <Route path="/group/face" element={<FacePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const button = await screen.findByRole('button', { name: /^建群/ })
    expect(button.textContent).toContain('3')
    expect((button as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByText('阿梅').textContent).toBe('阿梅')
    expect(screen.getByText('我').textContent).toBe('我')
    expect(screen.queryAllByText('我')).toHaveLength(1)
    expect(screen.getByText('阿周')).toBeTruthy()
  })

  it('switches to joining and names the owner once somebody built the group', async () => {
    answered.data = { code: '0314', members: [{ userId: 'u1', name: '我', image: null, me: true }], owner: null, expiresAt: Date.now() + 60_000, groupId: null, full: false }
    polled.data = { code: '0314', members: [{ userId: 'u1', name: '我', image: null, me: true }, { userId: 'u2', name: '同事', image: null, me: false }], owner: '同事', expiresAt: Date.now() + 60_000, groupId: 'g9', full: false }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/group/face?code=0314']}>
          <Routes>
            <Route path="/group/face" element={<FacePage />} />
            <Route path="/group/:groupId" element={<Landed />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(await screen.findByRole('button', { name: '进入这个群' })).toBeTruthy()
    expect(screen.getByText((text) => text.includes('同事') && text.includes('建好'))).toBeTruthy()
  })

  it('works on the first tap even before the poll has answered', async () => {
    refetch.mockImplementation(async () => {
      polled.data = { code: '0314', members: [{ userId: 'u1', name: '我', image: null, me: true }, { userId: 'u2', name: '同事', image: null, me: false }], owner: null, expiresAt: Date.now() + 60_000, groupId: null, full: false }
      return { data: polled.data }
    })
    mutateAsync.mockResolvedValue({ groupId: 'g9' })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/group/face?code=0314']}>
          <Routes>
            <Route path="/group/face" element={<FacePage />} />
            <Route path="/group/:groupId" element={<Landed />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.click(await screen.findByRole('button', { name: /建群|进入这个群/ }))
    await waitFor(() => expect(refetch).toHaveBeenCalled())
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled())
    expect(await screen.findByText('到了 g9')).toBeTruthy()
  })
})

  it('shows expired when the local clock passes expiresAt even with the stream connected', async () => {
    polled.data = { code: '0314', members: [{ userId: 'u1', name: '我', image: null, me: true }], owner: null, expiresAt: Date.now() - 1, groupId: null, full: false }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/group/face?code=0314']}>
          <Routes>
            <Route path="/group/face" element={<FacePage />} />
            <Route path="/group/:groupId" element={<Landed />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('button', { name: '重新输入' })).toBeTruthy()
  })
