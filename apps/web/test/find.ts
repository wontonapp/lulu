import { waitFor } from '@testing-library/react'

/**
 * Finds controls by what they are, not by what they say, so rewording a label
 * does not fail tests whose subject is navigation.
 */
export function backButtons(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-back]')]
}

export function findBack(timeout = 1000): Promise<HTMLElement> {
  return waitFor(() => {
    const back = backButtons()[0]
    if (!back) throw new Error('no back control on the page')
    return back
  }, { timeout })
}

export function linkTo(href: string): HTMLAnchorElement | null {
  return document.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)
}

export function findLinkTo(href: string, timeout = 1000): Promise<HTMLAnchorElement> {
  return waitFor(() => {
    const link = linkTo(href)
    if (!link) throw new Error(`no link to ${href}`)
    return link
  }, { timeout })
}
