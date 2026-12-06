import { describe, expect, it } from 'vitest'

import { BASE_PROMPT, finalPrompt, LOOP_TAIL, ONCE_TAIL } from '../src/gen/prompt.js'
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
})

describe('motion check', () => {
  it('accepts the shipped state motions', () => {
    for (const state of CHARACTER_STATES) expect(() => checkCollated(transform(state.motion), 'transform')).not.toThrow()
  })

  it.each(['tail', 'mouth', 'nose', 'teeth', 'tongue', 'paw', 'leg', 'arm', 'body', 'confetti', 'particles'])(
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

  it('matches whole words in any case', () => {
    expect(() => checkCollated(transform('The character stays put.'), 'transform')).not.toThrow()
    expect(() => checkCollated(transform('The character does one slow TAIL.'), 'transform')).toThrow('不要写 TAIL ')
  })

  it('needs a closing period', () => {
    expect(() => checkCollated(transform('The character blinks'), 'transform')).toThrow('以句号结尾')
  })

  it('stores the motion without a closing sentence the model wrote', () => {
    expect(checkCollated(transform(`The character blinks once. ${LOOP_TAIL}`), 'transform').actions[0]!.motion).toBe('The character blinks once.')
    expect(checkCollated(transform(`The character blinks once. ${ONCE_TAIL}`), 'transform').actions[0]!.motion).toBe('The character blinks once.')
  })
})
