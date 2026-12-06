/**
 * Resolve a `next=` target to a same-origin path. Anything else (javascript:,
 * data:, another site, protocol-relative `//`, backslash tricks) falls back to
 * the home page, so `location.assign(next)` cannot run script or leave the site.
 */
export function safeNext(raw: string | null | undefined, here: URL | Location = window.location): string {
  try {
    const url = new URL(raw || '/', here.origin)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== here.origin) return '/'
    // A pathname starting with `//` would be parsed as protocol-relative by
    // location.assign even though the URL object kept our origin.
    return `${url.pathname}${url.search}${url.hash}`.replace(/^\/{2,}/, '/')
  } catch {
    return '/'
  }
}
