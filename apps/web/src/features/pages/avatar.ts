const COLORS = ['#c7c9d1', '#e5a87a', '#9bbf9a', '#8fb2d6', '#c9a2c4', '#d6c58f']

export function colorOf(id: string): string {
  return COLORS[[...id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % COLORS.length]!
}

/** Always-renderable stand-in for a profile photo: initials on a stable colour. */
export function avatarOf(name: string, id: string): string {
  const initials = name.trim().slice(0, 2) || '?'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="${colorOf(id)}"/><text x="20" y="26" text-anchor="middle" font-family="system-ui" font-size="16" fill="#fff">${initials.replace(/[<>&]/g, '')}</text></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}
