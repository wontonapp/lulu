/**
 * The workspace already shows a preview card, so a raw gate URL in the reply is
 * noise. Replace only our own signed `/p/<task>/…?exp=…&sig=…` links; ordinary
 * URLs the user asked for stay untouched.
 */
const PREVIEW_URL =
  String.raw`https?:\/\/[^\s<>()\[\]"'，。；：！？]*\/p\/[\w-]+\/[^\s<>()\[\]"'，。；：！？]*\?[^\s<>()\[\]"'，。；：！？]*\bexp=\d+[^\s<>()\[\]"'，。；：！？]*\bsig=[\w-]+`
const BARE = new RegExp(PREVIEW_URL, 'g')
const ANGLED = new RegExp(String.raw`<${PREVIEW_URL}>`, 'g')
const MARKDOWN = new RegExp(String.raw`!?\[([^\]\n]{1,80})\]\(${PREVIEW_URL}\)`, 'g')
export const PREVIEW_LINK_TEXT = '结果在上面的卡片里'

export function humanizePreviewLinks(text: string): string {
  if (text === '') return text
  return text
    .replace(MARKDOWN, (_whole, label: string) => (label.trim() === '' ? PREVIEW_LINK_TEXT : label.trim()))
    .replace(ANGLED, PREVIEW_LINK_TEXT)
    .replace(BARE, PREVIEW_LINK_TEXT)
}
