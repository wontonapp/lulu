import fc from 'fast-check'

// CI sets FC_SEED so a red property run can be replayed. Without it, fast-check
// draws a fresh seed per assertion, which is what local runs and the nightly do.
// A failure report always carries its own seed.
const raw = process.env.FC_SEED

if (raw !== undefined && raw !== '') {
  const seed = Number(raw)
  if (!Number.isSafeInteger(seed)) throw new Error(`FC_SEED is not an integer: ${raw}`)
  fc.configureGlobal({ seed })
}
