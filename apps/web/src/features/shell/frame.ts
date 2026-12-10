import { createContext, useContext } from 'react'

import { routePattern } from '@/lib/track'

export type Tab = 'chat' | 'me' | 'messages'

/** Pages that carry the phone tab bar, and which tab they light. */
const TABS: Record<string, Tab> = {
  '/': 'chat',
  '/add/:userId': 'chat',
  '/messages': 'messages',
  '/me': 'me',
  '/scheduled/new': 'me',
  '/scheduled/:id': 'me',
  '/pages/:id': 'me',
  '/pets': 'chat',
  '/pets/shop': 'chat',
  '/pets/mint': 'chat',
  '/pets/activities': 'chat',
  '/pets/starter': 'chat',
}

export function tabFor(pathname: string): Tab | null {
  // The router matches `/me/` as `/me`; the bar has to agree.
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return TABS[path] ?? TABS[routePattern(path)] ?? null
}

export interface Frame {
  /** The shell holds the screen height and the tab bar; the page fills what is left. */
  framed: boolean
}

export const FrameContext = createContext<Frame>({ framed: false })

/** Full-height class for a page root: the shell's leftover when framed (at least the screen above the tab bar), the screen otherwise. */
export function useFrameHeight(): string {
  return useContext(FrameContext).framed ? 'h-full fill-screen' : 'h-dvh'
}

/** Marks the part of the screen a page owns, beside the rail or above the tab bar, so a wait for the next page covers it and leaves the rest. */
export const PAGE_AREA = { 'data-page-area': '' }
export const PAGE_AREA_SELECTOR = '[data-page-area]'
