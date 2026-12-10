const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const HAN = /\p{Script=Han}/u
// A remark after a name: 张三（产品）, 阿周[设计].
const REMARK = /[（(【\[][^）)】\]]*[）)】\]]/g

const graphemes = (value: string): string[] => Array.from(segmenter.segment(value), (part) => part.segment)

/** First visible character, keeping emoji/ZWJ sequences whole. */
export function firstGrapheme(value: string): string {
  return graphemes(value)[0] ?? value.slice(0, 1)
}

/**
 * The letters a person's colour tile carries. A Chinese name keeps its last
 * `max` Chinese characters: given names tell people apart where a shared first
 * character (阿周, 阿梅) does not, and a remark in brackets, a number or an
 * emoji after the name is not part of it. Other names use the first letter of
 * up to `max` words.
 */
export function initials(name: string, max = 2): string {
  const text = name.trim()
  if (text === '') return ''
  const han = graphemes(text.replace(REMARK, '')).filter((part) => HAN.test(part))
  if (han.length > 0) return han.slice(-max).join('')
  const words = text.split(/[\s\-_.]+/).filter((word) => word !== '')
  return words.slice(0, max).map(firstGrapheme).join('').toUpperCase()
}
