#!/usr/bin/env node
// R40 latency baseline: register N users, send messages, then time the message
// and page-open paths. Usage: node scripts/r40-bench.mjs <api> <web> [users] [sends]
const [, , apiBase = 'http://127.0.0.1:3343', webBase = 'http://127.0.0.1:3344', userArg = '5', sendArg = '10'] = process.argv
const users = Number(userArg)
const sends = Number(sendArg)
const stamp = Date.now().toString(36)

function cookieOf(response) {
  const list = response.headers.getSetCookie?.() ?? []
  const pairs = list.filter((line) => !/max-age=0/i.test(line)).map((line) => line.split(';')[0])
  return pairs.join('; ')
}

async function register(index) {
  const username = `r40b${stamp}${index}`
  const response = await fetch(`${apiBase}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'r40-bench-pass', displayName: username }),
  })
  if (!response.ok) throw new Error(`register ${username}: ${response.status} ${await response.text()}`)
  return cookieOf(response)
}

async function json(path, cookie, init = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${apiBase}${path}`, {
      ...init,
      headers: { cookie, 'content-type': 'application/json', ...(init.headers ?? {}) },
    })
    if (response.status === 401 && attempt === 0) continue
    if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status} ${await response.text()}`)
    return response.json()
  }
}

function quantile(sorted, q) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
}

async function time(label, count, run) {
  const values = []
  for (let i = 0; i < count; i += 1) {
    const start = performance.now()
    await run(i)
    values.push(performance.now() - start)
  }
  values.sort((a, b) => a - b)
  console.log(`${label} p50=${quantile(values, 0.5).toFixed(1)}ms p99=${quantile(values, 0.99).toFixed(1)}ms n=${count}`)
}

const sessions = await Promise.all(Array.from({ length: users }, (_, index) => register(index)))
const mains = await Promise.all(sessions.map((cookie) => json('/api/agent', cookie).then((body) => body.agent.mainChatId)))
for (let round = 0; round < sends; round += 1) {
  await Promise.all(
    sessions.map((cookie, index) =>
      json(`/api/tasks/${mains[index]}/messages`, cookie, { method: 'POST', body: JSON.stringify({ text: `bench ${round}` }) }),
    ),
  )
}

// Let the queue absorb the burst before timing.
await new Promise((resolve) => setTimeout(resolve, 3000))

await time('message', 100, async (i) => {
  const index = i % sessions.length
  await json(`/api/tasks/${mains[index]}/messages`, sessions[index], { method: 'POST', body: JSON.stringify({ text: `timed ${i}` }) })
})
await time('page', 100, async () => {
  const response = await fetch(`${webBase}/`, { headers: { cookie: sessions[0] } })
  if (!response.ok) throw new Error(`page ${response.status}`)
  await response.arrayBuffer()
})
await time('agent-api', 100, async () => {
  await json('/api/agent', sessions[0])
})
console.log(`uptime: ${(await import('node:fs')).readFileSync('/proc/loadavg', 'utf8').trim()}`)
