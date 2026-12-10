// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { UserEvents } from '../src/features/events/live'
import { StylePage } from '../src/features/style/style-page'
import { describeCategory } from '../src/lib/errors'
import { setCacheOwner } from '../src/lib/query-cache'

import { findLinkTo } from './find'
import { action, asked, RULES, skillRow, styleMark, styleOf, stubPhone, stubStyleServer, type StyleWorld } from './style-world'

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), toasts) }))

type Options = { onFrame?: (frame: { event?: string; data: string }) => unknown }
const streams = vi.hoisted(() => ({ last: null as Options | null }))
vi.mock('../src/lib/sse', () => ({
  streamSse: (options: Options) => {
    streams.last = options
    return new Promise(() => undefined)
  },
}))

let world: StyleWorld

beforeEach(() => {
  setCacheOwner('u1', true)
  stubPhone()
  streams.last = null
  toasts.error.mockClear()
  world = {
    style: null,
    skills: [{ id: 's1', name: '利落', enabled: true }, { id: 's2', name: '温柔', enabled: true }, { id: 's3', name: '关着的', enabled: false }],
    requests: [],
  }
  stubStyleServer(world)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setCacheOwner(null)
})

function mount(): void {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/settings/style']}>
        <UserEvents>
          <Routes>
            <Route path="/settings/style" element={<StylePage />} />
          </Routes>
        </UserEvents>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const ready = () => styleOf('s1', '利落')
const until = async (find: () => unknown): Promise<void> => { await waitFor(() => expect(find()).toBeTruthy()) }

describe('the speech style page', () => {
  it('lists the skills that are on, and picking one starts the extraction', async () => {
    mount()
    await until(() => skillRow('s1'))
    expect(skillRow('s3')).toBeNull()
    fireEvent.click(skillRow('s1')!)
    await waitFor(() => expect(asked(world, 'PUT', '/api/speech-style')).toEqual([expect.objectContaining({ body: { connectorId: 's1' } })]))
    await until(() => styleMark('extracting'))
  })

  it('switches to another skill while one is already in use', async () => {
    world.style = ready()
    mount()
    await screen.findByText(RULES)
    await until(() => skillRow('s2'))
    fireEvent.click(skillRow('s2')!)
    await waitFor(() => expect(asked(world, 'PUT', '/api/speech-style')).toEqual([expect.objectContaining({ body: { connectorId: 's2' } })]))
    await until(() => styleMark('extracting'))
  })

  it('shows the rules once the server says the extraction is done, without polling', async () => {
    mount()
    await until(() => skillRow('s1'))
    fireEvent.click(skillRow('s1')!)
    await until(() => styleMark('extracting'))
    // Let the re-read that follows the save land first, so the frame alone has to bring the rules in.
    await waitFor(() => expect(asked(world, 'GET', '/api/speech-style').length).toBeGreaterThanOrEqual(2))
    await act(async () => undefined)
    world.style = ready()
    expect(screen.queryByText(RULES)).toBeNull()
    await act(async () => streams.last!.onFrame!({ data: JSON.stringify({ kind: 'style', payload: {} }) }))
    expect(await screen.findByText(RULES)).toBeTruthy()
  })

  it('redoes the extraction on request', async () => {
    world.style = ready()
    mount()
    await screen.findByText(RULES)
    fireEvent.click(action('redo')!)
    await waitFor(() => expect(asked(world, 'POST', '/api/speech-style/refresh')).toHaveLength(1))
    await until(() => styleMark('extracting'))
    expect(screen.queryByText(RULES)).toBeNull()
  })

  it('says what went wrong in plain words and cannot be retried again while the first retry is out', async () => {
    world.style = styleOf('s1', '利落', 'failed', { errorCategory: 'skill_empty', message: 'no SKILL.md body' })
    mount()
    expect(await screen.findByText(describeCategory('skill_empty').title)).toBeTruthy()
    expect(describeCategory('skill_empty').title).not.toBe(describeCategory(undefined).title)
    // Retry and "no longer" sit in one row.
    expect(action('retry')!.parentElement).toBe(action('clear')!.parentElement)
    let release = (): void => undefined
    world.gate = new Promise<void>((resolve) => { release = resolve })
    fireEvent.click(action('retry')!)
    await waitFor(() => expect(action('retry')!.disabled).toBe(true))
    expect(action('clear')!.disabled).toBe(true)
    fireEvent.click(action('retry')!)
    release()
    await until(() => styleMark('extracting'))
    expect(asked(world, 'POST', '/api/speech-style/refresh')).toHaveLength(1)
  })

  it('drops the style on "no longer" and goes back to the list of skills', async () => {
    world.style = ready()
    mount()
    expect(await screen.findByText(RULES)).toBeTruthy()
    fireEvent.click(action('clear')!)
    await waitFor(() => expect(asked(world, 'DELETE', '/api/speech-style')).toHaveLength(1))
    await waitFor(() => expect(screen.queryByText(RULES)).toBeNull())
    await until(() => skillRow('s2'))
  })

  it('tells the user a write failed and does not pretend it worked', async () => {
    world.failWrites = true
    mount()
    await until(() => skillRow('s1'))
    fireEvent.click(skillRow('s1')!)
    await waitFor(() => expect(toasts.error).toHaveBeenCalled())
    expect(styleMark('extracting')).toBeNull()
    expect(world.style).toBeNull()
  })

  it('goes back to "no style" and drops the skill from the list when the refresh finds it gone', async () => {
    world.style = styleOf('s1', '利落', 'failed', { errorCategory: 'upstream_error' })
    world.gone = true
    mount()
    await until(() => action('retry'))
    world.skills = world.skills.filter((one) => one.id !== 's1')
    fireEvent.click(action('retry')!)
    await waitFor(() => expect(asked(world, 'POST', '/api/speech-style/refresh')).toHaveLength(1))
    await until(() => skillRow('s2'))
    await waitFor(() => expect(skillRow('s1')).toBeNull())
    expect(action('retry')).toBeNull()
    expect(toasts.error).not.toHaveBeenCalled()
  })

  it('names the reason when the server refuses a skill', async () => {
    world.refuseWith = 'skill_empty'
    mount()
    await until(() => skillRow('s1'))
    fireEvent.click(skillRow('s1')!)
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(describeCategory('skill_empty').title, expect.anything()))
  })

  it.each(['invalid_input', 'connector_missing', 'skill_empty', 'connect_failed', 'permission_denied', 'quota_exceeded', 'upstream_error'])('has its own words for the category %s', (category) => {
    expect(describeCategory(category).title).not.toBe(describeCategory(undefined).title)
  })

  it('points at "find more" when no skill is installed', async () => {
    world.skills = []
    mount()
    expect((await findLinkTo('/settings/connect/more')).getAttribute('href')).toBe('/settings/connect/more')
  })

  it('points at the installed list, not at "find more", when every skill is off', async () => {
    world.skills = [{ id: 's3', name: '关着的', enabled: false }]
    mount()
    await findLinkTo('/settings/connect')
    expect(document.querySelector('a[href="/settings/connect/more"]')).toBeNull()
  })
})
