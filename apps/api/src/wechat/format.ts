import { publicUrl } from '../public-origin.js'
export { PublicOriginError } from '../public-origin.js'

function absolute(url: string, origin: string): string {
  return /^https?:\/\//i.test(url) || url.startsWith('/') ? publicUrl(url, origin) : url
}

/**
 * WeChat bubbles are plain text. Keep code and tables, strip decorative
 * Markdown, and make in-site links absolute.
 */
export function toText(markdown: string, origin: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let fence = false
  for (const line of lines) {
    if (line.trimStart().startsWith('```')) {
      fence = !fence
      out.push(line.trimStart())
      continue
    }
    if (fence) {
      out.push(line)
      continue
    }
    let text = line
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s{0,3}>\s?/, '')
      .replace(/!\[([^\]]*)\]\((\S+?)(?:\s+["'][^"']*["'])?\)/g, (_all, alt: string, url: string) => {
        const full = absolute(url, origin)
        return alt ? `图片：${alt} ${full}` : `图片：${full}`
      })
      .replace(/\[([^\]]+)\]\((\S+?)(?:\s+["'][^"']*["'])?\)/g, (_all, label: string, url: string) => `${label} ${absolute(url, origin)}`)
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/___([^_]+)___/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2')
    text = text.replace(/[ \t]+$/g, '')
    out.push(text)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Split on paragraphs, then lines, then spaces; never above `limit`. */
export function splitText(text: string, limit: number, maxParts: number): string[] {
  const parts: string[] = []
  let rest = text
  while (rest !== '' && parts.length < maxParts) {
    if (rest.length <= limit) {
      parts.push(rest)
      break
    }
    const window = rest.slice(0, limit)
    const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf(' '))
    const at = cut > limit * 0.4 ? cut : limit
    parts.push(rest.slice(0, at).trimEnd())
    rest = rest.slice(at).trimStart()
  }
  return parts.filter(Boolean)
}
