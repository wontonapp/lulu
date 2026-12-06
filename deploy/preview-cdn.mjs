/**
 * Off-box origins a preview page may load from, and the CSP that goes with the
 * sandbox. The list is the whole allowlist: adding a CDN means adding it here
 * (tests import the same constant).
 */
export const PREVIEW_CDN = [
  'https://cdnjs.cloudflare.com',
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
]

/**
 * `sandbox` has no allow-same-origin: every page gets an opaque origin. The
 * CDN list is unconditional; `connectOrigins` are the ones the page declared
 * and the viewer allowed, so only those join `connect-src`.
 */
export function previewCsp(frameAncestors, connectOrigins = []) {
  const connect = [...new Set(["'self'", ...connectOrigins])]
  return [
    'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads',
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${PREVIEW_CDN.join(' ')}`,
    `style-src 'self' 'unsafe-inline' ${PREVIEW_CDN.join(' ')}`,
    `font-src 'self' data: ${PREVIEW_CDN.join(' ')}`,
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    `connect-src ${connect.join(' ')}`,
    "form-action 'self'",
    "base-uri 'none'",
    // "*" lets a page frame another preview page (its own origin is opaque).
    `frame-ancestors ${frameAncestors.join(' ')} *`,
  ].join('; ')
}
