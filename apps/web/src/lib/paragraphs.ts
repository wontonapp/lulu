/**
 * Splits one message into chat bubbles on blank lines, leaving fenced code in
 * one piece. Blank lines at the edges do not make empty bubbles.
 */
export function splitParagraphs(text: string): string[] {
  const out: string[] = []
  let current: string[] = []
  let fence = false
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('```')) fence = !fence
    if (!fence && line.trim() === '') {
      if (current.length > 0) {
        out.push(current.join('\n'))
        current = []
      }
      continue
    }
    current.push(line)
  }
  if (current.length > 0) out.push(current.join('\n'))
  return out.length > 0 ? out : [text]
}
