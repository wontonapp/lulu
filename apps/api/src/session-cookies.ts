/**
 * Deletion cookies for a session header that turned up twice. Every path a
 * stale duplicate can sit on is cleared, for both the host-only and the
 * `__Host-` spelling, so the next login always recovers.
 */
export function sessionClearHeaders(proto: string | undefined, domain = 'atelier.test'): string[] {
  const secure = proto === 'https' ? '; Secure' : ''
  return ['/', '/api', '/api/auth'].flatMap((path) => [
    ...(proto === 'https' ? [`__Host-atelier.session_token=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Lax; Secure`] : []),
    `atelier.session_token=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Lax${secure}`,
    ...(domain === '' ? [] : [`atelier.session_token=; Domain=${domain}; Path=${path}; Max-Age=0; HttpOnly; SameSite=Lax${secure}`]),
  ])
}
