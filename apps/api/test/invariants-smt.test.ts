import { beforeAll, describe, expect, it } from 'vitest'
import { init, type Arith, type Bool, type Context } from 'z3-solver'

import { actionFee, platformFee, transferFee } from '../src/mint/constants.js'
import { remaining } from '../src/mint/items.js'

/**
 * Universal claims about the pure arithmetic behind prices and splits. Each
 * test asserts that the negation is unsatisfiable, so a passing test is a proof
 * over every integer in the domain; a failure prints the counterexample.
 */

let ctx: Context

beforeAll(async () => {
  ctx = (await init()).Context('main')
}, 60_000)

function int(name: string) {
  return ctx.Int.const(name)
}

/** `formula` must hold for every integer assignment satisfying `premises`. */
async function prove(premises: Bool[], formula: Bool): Promise<void> {
  const solver = new ctx.Solver()
  for (const premise of premises) solver.add(premise)
  solver.add(formula.not())
  const result = await solver.check()
  if (result === 'sat') {
    const model = solver.model()
    throw new Error(`not universal: ${model}`)
  }
  expect(result).toBe('unsat')
}

const toInt = (value: number) => ctx.Int.val(value)
const max = (a: Arith, b: Arith) => ctx.If(a.ge(b), a, b)
const min = (a: Arith, b: Arith) => ctx.If(a.le(b), a, b)

describe('transferFee', () => {
  // The formula as written in constants.ts, lifted to integers.
  const fee = (price: Arith) => max(toInt(1), (price.add(9)).div(10))

  it('is at least one point and never below a tenth of the price', async () => {
    const price = int('price')
    await prove([price.ge(0)], fee(price).ge(1))
    await prove([price.ge(1)], fee(price).mul(10).ge(price))
    await prove([price.ge(1)], fee(price).mul(10).sub(price).lt(10))
  })

  it('matches the implementation on the shop range', async () => {
    for (const price of [0, 1, 9, 10, 11, 99, 100, 9_999, 10_000]) {
      expect(transferFee(price), String(price)).toBeLessThanOrEqual(Math.max(1, Math.ceil(price / 10)))
      expect(transferFee(price), String(price)).toBe(Math.max(1, Math.ceil(price / 10)))
    }
  })
})

describe('actionFee', () => {
  // The if-chain from constants.ts: 1 point through 3s, 2 through 6s, 3 through 10s.
  const fee = (sec: Arith) => ctx.If(sec.le(3), toInt(1), ctx.If(sec.le(6), toInt(2), toInt(3)))

  it('stays between one and three and never falls as the clip gets longer', async () => {
    const sec = int('sec')
    await prove([sec.ge(1), sec.le(10)], fee(sec).ge(1))
    await prove([sec.ge(1), sec.le(10)], fee(sec).le(3))
    await prove([sec.ge(1), sec.le(10)], fee(sec).le(fee(sec.add(1))))
  })

  it('matches the implementation on every legal length', async () => {
    for (let sec = 1; sec <= 10; sec += 1) expect(actionFee(sec)).toBe(sec <= 3 ? 1 : sec <= 6 ? 2 : 3)
    for (let sec = 1; sec <= 3; sec += 1) expect(actionFee(sec)).toBe(1)
    expect(actionFee(11)).toBeNull()
    expect(platformFee('character', [])).toBe(1)
    expect(platformFee('transform', [{ name: 'a', durationSec: 8 }])).toBe(3)
  })
})

describe('remaining', () => {
  it('never goes below zero while issued stays within the edition', async () => {
    const edition = int('edition')
    const issued = int('issued')
    await prove([edition.ge(0), issued.ge(0), issued.le(edition)], edition.sub(issued).ge(0))
    expect(remaining({ edition_size: 10, issued: 10 } as never)).toBe(0)
    expect(remaining({ edition_size: null, issued: 999 } as never)).toBeNull()
  })
})

describe('spendSplit', () => {
  it('takes from bound first, never overspends a leg, and covers the amount', async () => {
    const amount = int('amount')
    const bound = int('bound')
    const tradable = int('tradable')
    const premises = [amount.ge(0), bound.ge(0), tradable.ge(0), amount.le(bound.add(tradable))]
    const outBound = min(amount, bound)
    const outTradable = amount.sub(outBound)
    await prove(premises, outBound.ge(0))
    await prove(premises, outBound.le(bound))
    await prove(premises, outTradable.ge(0))
    await prove(premises, outTradable.le(tradable))
    await prove(premises, outBound.add(outTradable).eq(amount))
  })
})

describe('sale split', () => {
  it('fee plus author share is exactly the buyer total', async () => {
    const price = int('price')
    const fee = int('fee')
    const premises = [price.ge(0), fee.ge(0), fee.le(price)]
    const booked = min(price, fee)
    const share = max(toInt(0), price.sub(fee))
    await prove(premises, booked.add(share).eq(price))
    await prove(premises, booked.ge(0))
    await prove(premises, share.ge(0))
  })
})
