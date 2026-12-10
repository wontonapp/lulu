import { describe, expect, it } from 'vitest'

import { chatPieces, splitParagraphs } from '../src/lib/paragraphs'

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

describe('chatPieces', () => {
  const whole = (text: string): void => expect(chatPieces(text)).toEqual([text])

  it('gives a few short plain sentences a bubble each', () => {
    expect(chatPieces('好的。\n\n我这就去查。')).toEqual(['好的。', '我这就去查。'])
  })

  it.each([
    ['a quote', '他是这么说的：\n\n> 周五前给你'],
    ['fenced code', '跑这个：\n\n```sh\nnpm test\n```'],
    ['a table', '对比一下：\n\n| 名字 | 价格 |\n| --- | --- |\n| 甲 | 3 |'],
    ['a table without edge pipes', '对比一下：\n\n名字 | 价格\n--- | ---\n甲 | 3'],
    ['a line that is all bold', '**注意**\n\n先备份。'],
    ['a rule of dashes', '第一部分\n\n---\n\n第二部分'],
    ['a rule of stars', '第一部分\n\n***\n\n第二部分'],
    ['a rule of underscores', '第一部分\n\n___\n\n第二部分'],
    ['a heading underlined with equals', '带新同事\n===\n\n先给地图。'],
    ['a heading underlined with dashes', '第一周\n---\n\n再给任务。'],
  ])('keeps a reply with %s whole', (_name, text) => whole(text))

  it('lets bold inside a sentence through', () => {
    expect(chatPieces('**注意**先备份。\n\n好了叫我。')).toHaveLength(2)
  })

  it('cuts at 80 characters a part and keeps 81 whole', () => {
    expect(chatPieces(`${'字'.repeat(80)}\n\n好。`)).toHaveLength(2)
    whole(`${'字'.repeat(81)}\n\n好。`)
  })

  it('cuts three parts and keeps four whole', () => {
    expect(chatPieces('一。\n\n二。\n\n三。')).toHaveLength(3)
    whole('一。\n\n二。\n\n三。\n\n四。')
  })
})
