import { describe, expect, it } from 'vitest'

import { BASE_PROMPT, finalPrompt, LOOP_TAIL, ONCE_TAIL, USER_BASE_PROMPT } from '../src/gen/prompt.js'
import type { Collated } from '../src/mint/agent/model.js'
import { checkCollated } from '../src/mint/agent/model.js'
import { CHARACTER_STATES } from '../src/mint/constants.js'

function transform(motion: string): Collated {
  return {
    kind: 'transform',
    name: '眨眼',
    description: '',
    actions: [{ name: '眨眼', motion, durationSec: 3 }],
    appearance: { animal: '', colors: [], accessories: [] },
    needsImage: false,
    imageReason: '',
    summary: '照这个做。',
  }
}

describe('final prompt', () => {
  it('stays silent and closes with the sentence for the clip type, and only that one', () => {
    const loop = finalPrompt('The character rocks once.', 'loop')
    expect(loop.startsWith(BASE_PROMPT)).toBe(true)
    expect(loop).toContain('Silent.')
    expect(loop).not.toContain('Audio:')
    expect(loop.endsWith(LOOP_TAIL)).toBe(true)
    expect(loop).not.toContain(ONCE_TAIL)

    const once = finalPrompt('The character rocks once.', 'once')
    expect(once).toContain('Silent.')
    expect(once).not.toContain('Audio:')
    expect(once.endsWith(ONCE_TAIL)).toBe(true)
    expect(once).not.toContain(LOOP_TAIL)
  })

  it('uses the body-aware prefix for user characters only', () => {
    const user = finalPrompt('The character wags its tail once.', 'once', true)
    expect(user.startsWith(USER_BASE_PROMPT)).toBe(true)
    expect(user).toContain('same body shape, limbs, tail and face')
    expect(finalPrompt('The character rocks.', 'loop')).toContain('one round plush head')
  })
})

describe('motion check', () => {
  it('accepts the shipped state motions', () => {
    for (const state of CHARACTER_STATES) expect(() => checkCollated(transform(state.motion), 'transform')).not.toThrow()
  })

  it.each(['teeth', 'tongue', 'confetti', 'particles'])(
    'rejects the appearance word %s',
    (word) => {
      expect(() => checkCollated(transform(`The character does one slow ${word}.`), 'transform')).toThrow(`不要写 ${word} `)
    },
  )

  it.each(['smile', 'grin', 'laugh', 'happy', 'pleased', 'delighted', 'surprised', 'startled', 'shocked', 'yawn', 'speak', 'talk', 'say', 'sing', 'eat', 'shout', 'think'])(
    'rejects the face word %s',
    (word) => {
      expect(() => checkCollated(transform(`The character does one slow ${word}.`), 'transform')).toThrow(`不要写 ${word} `)
    },
  )

  it.each(['no', 'not', 'never', 'without'])('rejects the negation word %s', (word) => {
    expect(() => checkCollated(transform(`The character does one slow ${word} blink.`), 'transform')).toThrow(`不要写 ${word} `)
  })

  it('lets body and face words through, but matches nuisance words in any case', () => {
    for (const word of ['tail', 'mouth', 'nose', 'teeth', 'tongue', 'paw', 'leg', 'arm', 'body']) {
      if (['teeth', 'tongue'].includes(word)) continue
      expect(() => checkCollated(transform(`The character moves its ${word} once.`), 'transform')).not.toThrow()
    }
    expect(() => checkCollated(transform('The character stays put.'), 'transform')).not.toThrow()
    expect(() => checkCollated(transform('The character does one slow SMILE.'), 'transform')).toThrow('不要写 SMILE ')
  })

  it('needs a closing period', () => {
    expect(() => checkCollated(transform('The character blinks'), 'transform')).toThrow('以句号结尾')
  })

  it('stores the motion without a closing sentence the model wrote', () => {
    expect(checkCollated(transform(`The character blinks once. ${LOOP_TAIL}`), 'transform').actions[0]!.motion).toBe('The character blinks once.')
    expect(checkCollated(transform(`The character blinks once. ${ONCE_TAIL}`), 'transform').actions[0]!.motion).toBe('The character blinks once.')
  })
})

describe('collated summary', () => {
  it('drops trailing punctuation before appending the signature', () => {
    const raw: Collated = {
      kind: 'character',
      name: '小草帽',
      description: '一只小狐狸',
      actions: [],
      appearance: { animal: 'fox', colors: ['orange fur'], accessories: [] },
      signature: { name: '歪头', motion: 'The character tilts its head.', durationSec: 3 },
      needsImage: true,
      imageReason: '新角色',
      summary: '一只小狐狸。；',
    }
    checkCollated(raw, 'character')
    expect(raw.summary).toBe('一只小狐狸；专属动作：歪头（3 秒）')
  })

  it('keeps the trailing period when nothing is appended', () => {
    const potion = transform('The character blinks once.')
    potion.summary = '眨一下眼。'
    checkCollated(potion, 'transform')
    expect(potion.summary).toBe('眨一下眼。')
    const character: Collated = { ...potion, kind: 'character', actions: [], signature: { name: '歪头', motion: 'The character tilts its head.', durationSec: 3 } }
    character.summary = '一只小狐狸，专属动作是歪头。'
    checkCollated(character, 'character')
    expect(character.summary).toBe('一只小狐狸，专属动作是歪头。')
  })

  it('appends to the fallback without a double punctuation', () => {
    const raw: Collated = {
      kind: 'character',
      name: '小草帽',
      description: '',
      actions: [],
      appearance: { animal: 'fox', colors: ['orange fur'], accessories: [] },
      signature: { name: '歪头', motion: 'The character tilts its head.', durationSec: 3 },
      needsImage: true,
      imageReason: '新角色',
      summary: '',
    }
    checkCollated(raw, 'character')
    expect(raw.summary).toBe('照这个做；专属动作：歪头（3 秒）')
  })
})
