import { describe, expect, it } from 'vitest'

import { humanizePreviewLinks, PREVIEW_LINK_TEXT } from '../src/preview-links.js'

const own = 'http://192.0.2.10:3020/p/0f0f0f0f-1111-2222-3333-444444444444/index.html?exp=1765000000&sig=abc_DEF-123'

describe('preview link humanizer', () => {
  it('replaces a bare signed preview url', () => {
    expect(humanizePreviewLinks(`网页做好了：${own}。`)).toBe(`网页做好了：${PREVIEW_LINK_TEXT}。`)
  })

  it('keeps the label of a markdown link', () => {
    expect(humanizePreviewLinks(`[打开网页预览](${own})`)).toBe('打开网页预览')
  })

  it('replaces an angle-bracketed url and every occurrence', () => {
    expect(humanizePreviewLinks(`<${own}> 和 ${own}`)).toBe(`${PREVIEW_LINK_TEXT} 和 ${PREVIEW_LINK_TEXT}`)
  })

  it('drops the bang of an image link too', () => {
    expect(humanizePreviewLinks(`![截图](${own})`)).toBe('截图')
  })

  it('leaves ordinary links alone', () => {
    const ordinary = [
      'https://example.com/report.html',
      'http://192.0.2.10:3020/api/tasks/abc/files/out.xlsx',
      'https://example.com/docs?page=2',
    ].join(' ')
    expect(humanizePreviewLinks(ordinary)).toBe(ordinary)
  })

  it('does not eat the punctuation after a url', () => {
    expect(humanizePreviewLinks(`${own}, 可以看了`)).toBe(`${PREVIEW_LINK_TEXT}, 可以看了`)
  })
})
