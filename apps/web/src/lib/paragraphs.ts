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

/** Longest paragraph that still reads as a line of chat. */
const CHAT_LINE = 80
const CHAT_LINES = 3
// Headings (ATX and Setext), lists, quotes, code, rules, tables (a row that
// starts with a pipe, or the dashes-and-pipes line under a header row) and a
// line that is all bold, a heading by another name.
const STRUCTURE =
  /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||```|~~~|(=+|-+)\s*$|([-*_])(\s*\3){2,}\s*$|:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$|\*\*[^*]+\*\*\s*$|__[^_]+__\s*$)/m

/**
 * How a reply is laid out as bubbles. A reply is one bubble; only a few short
 * plain sentences, the way people send several messages in a row, get one
 * bubble each. Anything with structure, or long, stays whole.
 */
export function chatPieces(text: string): string[] {
  const parts = splitParagraphs(text)
  if (parts.length < 2 || parts.length > CHAT_LINES) return [text]
  if (parts.some((part) => [...part].length > CHAT_LINE || STRUCTURE.test(part))) return [text]
  return parts
}
