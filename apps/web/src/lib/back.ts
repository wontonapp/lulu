import { useCallback } from 'react'
import { generatePath, matchRoutes, useLocation, useNavigate } from 'react-router'

import { ROUTES } from '@/routes'

const TABLE = ROUTES.map((route) => ({ path: route.path, handle: route.parent }))

/** The page one level up from `pathname`, or null for a tab root and for an address that is no page. */
export function parentOf(pathname: string): string | null {
  const match = matchRoutes(TABLE, pathname)?.at(-1)
  const parent = match?.route.handle
  return parent ? generatePath(parent, match.params) : null
}

/** How many of this tab's history entries are ours; the router numbers them from 0. */
function entriesBehind(): number {
  const index = (window.history.state as { idx?: unknown } | null)?.idx
  return typeof index === 'number' ? index : 0
}

/**
 * The one back step every page uses. It is the browser's own back whenever an
 * earlier page of this app is behind us, so the two can never disagree. A page
 * opened by its address has nothing behind it: it steps up to its parent and
 * takes the child's place, so the browser's back does not return to the child.
 * `up` names that step for a layout whose parent would look the same as the
 * page itself.
 */
export function useBack(up?: string): () => void {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  return useCallback(() => {
    if (entriesBehind() > 0) void navigate(-1)
    else void navigate(up ?? parentOf(pathname) ?? '/messages', { replace: true })
  }, [navigate, pathname, up])
}
