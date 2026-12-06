/** Small, dependency-free statistics for experiment results. */

function erf(x: number): number {
  // Abramowitz & Stegun 7.1.26; plenty for p-values at two decimals.
  const sign = x < 0 ? -1 : 1
  const z = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * z)
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z)
  return sign * y
}

export function normalCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2))
}

export function twoProportionP(left: number, leftN: number, right: number, rightN: number): number {
  if (leftN === 0 || rightN === 0) return 1
  const pooled = (left + right) / (leftN + rightN)
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / leftN + 1 / rightN))
  if (se === 0) return 1
  return Math.min(1, 2 * (1 - normalCdf(Math.abs(left / leftN - right / rightN) / se)))
}

export function wilson(successes: number, total: number): [number, number] {
  if (total === 0) return [0, 1]
  const p = successes / total
  const z = 1.959963984540054
  const denominator = 1 + (z * z) / total
  const centre = (p + (z * z) / (2 * total)) / denominator
  const spread = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denominator
  return [Math.max(0, centre - spread), Math.min(1, centre + spread)]
}

/** P(treatment > control) under Beta(1,1) posteriors, normal approximation. */
export function winProbability(control: number, controlN: number, treatment: number, treatmentN: number): number {
  if (controlN === 0 || treatmentN === 0) return 0.5
  const meanA = (control + 1) / (controlN + 2)
  const meanB = (treatment + 1) / (treatmentN + 2)
  const varA = (meanA * (1 - meanA)) / (controlN + 3)
  const varB = (meanB * (1 - meanB)) / (treatmentN + 3)
  const spread = Math.sqrt(varA + varB)
  if (spread === 0) return meanB > meanA ? 1 : meanB < meanA ? 0 : 0.5
  return normalCdf((meanB - meanA) / spread)
}

function gammaSeries(a: number, x: number): number {
  let sum = 1 / a
  let term = sum
  for (let n = 1; n < 200; n += 1) {
    term *= x / (a + n)
    sum += term
    if (Math.abs(term) < Math.abs(sum) * 1e-12) break
  }
  return sum * Math.exp(-x + a * Math.log(x) - logGamma(a))
}

function gammaContinued(a: number, x: number): number {
  const tiny = 1e-300
  let b = x + 1 - a
  let c = 1 / tiny
  let d = 1 / b
  let h = d
  for (let i = 1; i < 200; i += 1) {
    const an = -i * (i - a)
    b += 2
    d = an * d + b
    if (Math.abs(d) < tiny) d = tiny
    c = b + an / c
    if (Math.abs(c) < tiny) c = tiny
    d = 1 / d
    const delta = d * c
    h *= delta
    if (Math.abs(delta - 1) < 1e-12) break
  }
  return Math.exp(-x + a * Math.log(x) - logGamma(a)) * h
}

function logGamma(z: number): number {
  const cof = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5]
  let y = z
  const tmp = z + 5.5 - (z + 0.5) * Math.log(z + 5.5)
  let ser = 1.000000000190015
  for (const c of cof) {
    y += 1
    ser += c / y
  }
  return -tmp + Math.log((2.5066282746310005 * ser) / z)
}

/** Upper regularized gamma Q(a, x): chi-square survival with a = df/2, x = stat/2. */
export function gammaQ(a: number, x: number): number {
  if (x <= 0) return 1
  return x < a + 1 ? 1 - gammaSeries(a, x) : gammaContinued(a, x)
}

/** p for sample-ratio mismatch versus declared weights (weights need not sum 1). */
export function srmP(observed: number[], weights: number[]): number {
  const total = observed.reduce((sum, value) => sum + value, 0)
  const weightSum = weights.reduce((sum, value) => sum + value, 0)
  if (total === 0 || weightSum === 0 || observed.length < 2) return 1
  let stat = 0
  for (const [index, value] of observed.entries()) {
    const expected = (total * (weights[index] ?? 0)) / weightSum
    if (expected > 0) stat += ((value - expected) ** 2) / expected
  }
  return gammaQ((observed.length - 1) / 2, stat / 2)
}
