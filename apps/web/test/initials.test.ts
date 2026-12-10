import { describe, expect, it } from 'vitest'

import { initials } from '../src/lib/initials'

describe('initials', () => {
  it('keeps a short Chinese name whole and the last two characters of a longer one', () => {
    expect(initials('阿周')).toBe('阿周')
    expect(initials('小林')).toBe('小林')
    expect(initials('欧阳小梅')).toBe('小梅')
    expect(initials('张')).toBe('张')
  })

  it('leaves out what follows a Chinese name: a remark, a number, an emoji', () => {
    expect(initials('张三（产品）')).toBe('张三')
    expect(initials('阿周 2')).toBe('阿周')
    expect(initials('阿周🙂')).toBe('阿周')
    expect(initials('阿𠀋')).toBe('阿𠀋')
  })

  it('takes the last character where there is room for one', () => {
    expect(initials('阿周', 1)).not.toBe(initials('阿梅', 1))
  })

  it('uses up to two capital letters for names in other scripts', () => {
    expect(initials('Anna')).toBe('A')
    expect(initials('anna lee')).toBe('AL')
    expect(initials('Jean Paul Sartre')).toBe('JP')
  })

  it('has nothing for a blank name', () => {
    expect(initials('  ')).toBe('')
  })
})
