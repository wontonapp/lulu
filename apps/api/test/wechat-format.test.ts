import { describe, expect, it } from 'vitest'

import { PublicOriginError, splitText, toText } from '../src/wechat/format.js'

describe('wechat text formatting', () => {
  it('strips decoration and makes in-site links absolute', () => {
    const text = toText(
      '# 做好了\n\n**报告**在这里：[周报.xlsx](/api/deliverables/d1/download)，也可以看图 ![封面](/pages/p1/cover.png)。\n\n> 注意保存。',
      'https://example.test',
    )
    expect(text).toBe(
      '做好了\n\n报告在这里：周报.xlsx https://example.test/api/deliverables/d1/download，也可以看图 图片：封面 https://example.test/pages/p1/cover.png。\n\n注意保存。',
    )
  })

  it('names an unconfigured origin and refuses intranet links', () => {
    const fail = (markdown: string, origin: string): PublicOriginError => {
      try {
        toText(markdown, origin)
      } catch (error) {
        expect(error).toBeInstanceOf(PublicOriginError)
        return error as PublicOriginError
      }
      throw new Error('did not throw')
    }
    expect(fail('[文件](/file)', '').reason).toBe('unconfigured')
    expect(fail('[文件](/file)', '').url).toBe('/file')
    const privateOrigin = fail('[文件](/file)', 'http://192.168.0.20:3020')
    expect(privateOrigin.reason).toBe('invalid')
    expect(privateOrigin.url).toContain('192.168.0.20')
    const privateUrl = fail('[文件](https://box.local/file)', 'https://lulu.example.com')
    expect(privateUrl.reason).toBe('invalid')
    expect(privateUrl.url).toContain('box.local')
    const internal = fail('[内网](http://192.168.1.5/a)', '')
    expect(internal.reason).toBe('invalid')
    expect(internal.source).toBe('url')
    expect(internal.url).toBe('http://192.168.1.5/a')
    expect(toText('没有链接', '')).toBe('没有链接')
    expect(toText('[外链](https://example.com)', '')).toBe('外链 https://example.com')
    expect(toText('[文件](/file)', 'https://lulu.example.com')).toContain('https://lulu.example.com/file')
  })

  it('keeps code fences and tables', () => {
    const text = toText('```\n**不减**\n```\n\n| a | b |\n| - | - |', 'https://x')
    expect(text).toContain('**不减**')
    expect(text).toContain('| a | b |')
  })

  it('splits on boundaries under the limit and respects the part cap', () => {
    const text = `${'甲'.repeat(1_200)}\n\n${'乙'.repeat(1_200)}\n\n${'丙'.repeat(1_200)}`
    const parts = splitText(text, 2_000, 8)
    expect(parts).toHaveLength(3)
    expect(parts.every((part) => part.length <= 2_000)).toBe(true)
    const joined = parts.join('')
    expect(joined.match(/甲/g)).toHaveLength(1_200)
    expect(joined.match(/丙/g)).toHaveLength(1_200)
    expect(splitText(text, 1_000, 2)).toHaveLength(2)
  })
})
