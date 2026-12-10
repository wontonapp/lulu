import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { AdminBountiesPage } from '../src/features/bounties/admin-list-page'
import { AdminBountyPage } from '../src/features/bounties/admin-detail-page'
import { BountyDeliverPage } from '../src/features/bounties/deliver-page'
import { BountyDeliveryPage } from '../src/features/bounties/delivery-page'
import { BountyDetailPage } from '../src/features/bounties/detail-page'
import { BountyDisputePage } from '../src/features/bounties/dispute-page'
import { BountiesPage } from '../src/features/bounties/list-page'
import { BountyNewPage } from '../src/features/bounties/new-page'
import { ThemeProvider } from '../src/lib/theme'

import { install, type World } from './bounty-world'

function Where() {
  const location = useLocation()
  return <span data-testid="where">{location.pathname + location.search}</span>
}

/** Every bounty page on its real address, with a bare stand-in for the pages they hand over to. */
export function mount(path: string, w: World) {
  install(w)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
  const page = (element: ReactElement): ReactElement => <>{element}<Where /></>
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/bounties" element={page(<BountiesPage />)} />
              <Route path="/bounties/new" element={page(<BountyNewPage />)} />
              <Route path="/bounties/:id" element={page(<BountyDetailPage />)} />
              <Route path="/bounties/:id/deliver" element={page(<BountyDeliverPage />)} />
              <Route path="/bounties/:id/deliveries/:deliveryId" element={page(<BountyDeliveryPage />)} />
              <Route path="/bounties/:id/dispute" element={page(<BountyDisputePage />)} />
              <Route path="/admin/bounties" element={page(<AdminBountiesPage />)} />
              <Route path="/admin/bounties/:id" element={page(<AdminBountyPage />)} />
              <Route path="/t/:taskId" element={page(<main>任务</main>)} />
              <Route path="*" element={page(<main>别处</main>)} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

export const where = (): string => screen.getByTestId('where').textContent ?? ''

/** The confirm key of an open dialog is the last button in it; the way out comes first. */
export async function confirmDialog(): Promise<void> {
  const dialog = await waitFor(() => {
    const open = openDialog()
    if (!open) throw new Error('no dialog is open')
    return open
  })
  const buttons = within(dialog).getAllByRole('button')
  fireEvent.click(buttons[buttons.length - 1]!)
}

export const openDialog = (): HTMLElement | null => screen.queryByRole('alertdialog') ?? screen.queryByRole('dialog')
