/** Server duplicate decides the badge and the only remaining subtitle. */
export function resultCopy(isNew) {
  return { isNew, line: isNew ? '' : '又扭到这一只了。' }
}

/** Result-card retry label and disabled state for the current balance. */
export function againState(canPay, price) {
  return canPay ? { disabled: false, label: `再扭一次 · ${price} 点数` } : { disabled: true, label: '点数不足' }
}

/** Random 1–3 values with different neighbours; test helper, no tier is involved. */
export function starFlicker(rng, length = 15) {
  const seq = []
  while (seq.length < length) {
    const prev = seq.at(-1)
    const choices = [1, 2, 3].filter((value) => value !== prev)
    seq.push(choices[Math.min(choices.length - 1, Math.floor(rng() * choices.length))])
  }
  return seq
}

/** The pressed star; 1–3 regardless of tier. */
export function starPress(rng = Math.random) {
  return 1 + Math.floor(rng() * 3)
}

/** Random flicker until the animation explicitly settles it, then hold the real value. */
export function createFlicker(paint, { rng = Math.random, minMs = 110, maxMs = 150, now = () => performance.now(), onSettle = () => {} } = {}) {
  let value = 0
  let stopped = false
  let landing = false
  let timer = 0
  let jumps = 0
  const started = now()
  const next = () => {
    if (landing) return
    value = [1, 2, 3].filter((n) => n !== value)[Math.min(1, Math.floor(rng() * 2))]
    paint(value)
    jumps += 1
    timer = setTimeout(next, minMs + rng() * (maxMs - minMs))
  }
  value = 1 + Math.floor(rng() * 3)
  paint(value)
  timer = setTimeout(next, minMs)
  return {
    settle() {
      return new Promise((resolve) => {
        let done = false
        const land = () => {
          if (done) return
          const left = 1300 - (now() - started)
          if (left > 0 || jumps < 8) { setTimeout(land, Math.min(Math.max(left, 25), 50)); return }
          done = true
          onSettle()
          resolve()
        }
        land()
      })
    },
    stop() {
      if (stopped) return
      stopped = true
      landing = true
      clearTimeout(timer)
    },
  }
}

/** New pulls start one below the server count; duplicates do not move it. */
export function ownedBefore(owned, isNew) {
  return isNew ? Math.max(0, owned - 1) : owned
}
