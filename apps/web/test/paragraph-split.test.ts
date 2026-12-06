import { describe, expect, it } from 'vitest'

import { splitParagraphs } from '../src/lib/paragraphs'

describe('splitParagraphs', () => {
  it('puts each paragraph in its own bubble', () => {
    expect(splitParagraphs('第一段\n\n第二段\n\n第三段')).toEqual(['第一段', '第二段', '第三段'])
  })

  it('keeps a fenced block in one piece even with blank lines inside', () => {
    expect(splitParagraphs('看这个：\n\n```js\nconst a = 1\n\nconst b = 2\n```\n\n就这样')).toEqual([
      '看这个：',
      '```js\nconst a = 1\n\nconst b = 2\n```',
      '就这样',
    ])
  })

  it('ignores edge blank lines', () => {
    expect(splitParagraphs('\n\n只有一段\n\n')).toEqual(['只有一段'])
  })

  it('streaming text without a blank line stays one bubble', () => {
    expect(splitParagraphs('正在写的半句')).toEqual(['正在写的半句'])
  })
})
