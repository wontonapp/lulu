const CJK = /[\u3400-\u9fff]/u
const CONTROL = /[\u0000-\u001f\u007f]/gu

/**
 * One prompt-safe catalog line: a third-party description can carry newlines,
 * fake headings, backticks or quotes. It is display text, never instructions.
 */
export function cleanLine(description: string, fallback: string): string {
  let text = description
    .normalize('NFKC')
    .replace(CONTROL, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  for (;;) {
    const next = text.replace(/^[#>*+-]+\s*/u, '')
    if (next === text) break
    text = next
  }
  if (text === '') text = fallback
  return text.length > 100 ? `${text.slice(0, 99)}…` : text
}

export function hasChinese(text: string): boolean {
  return CJK.test(text)
}
