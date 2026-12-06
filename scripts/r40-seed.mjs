#!/usr/bin/env node
// Seed a throwaway instance with enough behaviour to look at the admin pages.
// Usage: node scripts/r40-seed.mjs <api> <admin-key>
const [, , api = 'http://127.0.0.1:3329', adminKey = ''] = process.argv
const stamp = Date.now().toString(36)
const admin = { 'x-api-key': adminKey, 'content-type': 'application/json' }
const DAY = 86_400_000

async function call(path, init = {}, cookie = '') {
  const response = await fetch(`${api}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) } })
  const text = await response.text()
  if (!response.ok) throw new Error(`${path}: ${response.status} ${text}`)
  return text === '' ? null : JSON.parse(text)
}

function cookieOf(response) {
  return (response.headers.getSetCookie?.() ?? []).filter((line) => !/max-age=0/i.test(line)).map((line) => line.split(';')[0]).join('; ')
}

async function user(index) {
  const username = `demo${stamp}${index}`
  const response = await fetch(`${api}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'demo-password-1', displayName: `体验者 ${index + 1}` }) })
  if (!response.ok) throw new Error(await response.text())
  const cookie = cookieOf(response)
  const me = await call('/api/auth/me', {}, cookie)
  return { id: me.user.id, cookie, username }
}

async function events(person, list) {
  await call('/api/track', { method: 'POST', body: JSON.stringify({ events: list }) }, person.cookie)
}

const people = []
for (let i = 0; i < 24; i += 1) people.push(await user(i))

for (const [index, person] of people.entries()) {
  await events(person, [
    { name: 'page.view', props: { route: '/' }, path: '/' },
    { name: 'page.openMs', props: { route: '/', ms: 120 + index * 7 }, path: '/' },
    { name: 'nav.click', props: { tab: 'me' } },
  ])
  if (index < 18) {
    await events(person, [
      { name: 'onboarding.step', props: { step: 'start' } },
      { name: 'onboarding.step', props: { step: 'pet_picked' } },
    ])
  }
  if (index < 14) await events(person, [{ name: 'onboarding.step', props: { step: 'named' } }])
  if (index < 11) await events(person, [{ name: 'message.sent', props: { kind: 'main', chars: 12 }, path: '/' }])
  if (index < 8) await events(person, [{ name: 'task.started', props: { kind: 'task' } }])
  if (index < 5) await events(person, [{ name: 'task.finished', props: { kind: 'task', durationMs: 20_000 + index * 3_000 } }])
  if (index % 4 === 0) await events(person, [{ name: 'gacha.opened', props: {} }, { name: 'mint.order_created', props: { kind: 'character' } }])
  if (index % 5 === 0) await events(person, [{ name: 'lulu.proactive', props: {} }])
  if (index % 5 === 0 && index > 0) await events(person, [{ name: 'lulu.replied', props: { delayMs: 30_000 + index * 1_000 } }])
  if (index % 7 === 0) await events(person, [{ name: 'error.shown', props: { code: 'offline', route: '/tasks' } }, { name: 'error.retry', props: { code: 'offline', route: '/tasks' } }])
}

const experiment = await call('/api/admin/experiments', {
  method: 'POST',
  headers: admin,
  body: JSON.stringify({
    key: `checkout_${stamp}`,
    name: '新引导流程',
    kind: 'experiment',
    variants: [
      { name: 'control', weight: 50 },
      { name: 'variant', weight: 50 },
    ],
    primaryMetric: { type: 'conversion', event: 'task.finished', windowDays: 7 },
    guardrails: [{ type: 'rate', event: 'task.failed', denominator: 'task.started', windowDays: 7 }],
  }),
})
await call(`/api/admin/experiments/${experiment.experiment.id}/status`, { method: 'POST', headers: admin, body: JSON.stringify({ status: 'running' }) })
for (const person of people) await call(`/api/experiments/${experiment.experiment.key}`, {}, person.cookie)
const variantUsers = people.filter((_, index) => index % 2 === 1)
for (const person of variantUsers.slice(0, 7)) await events(person, [{ name: 'task.finished', props: { kind: 'task', durationMs: 18_000 } }])
for (const person of people.filter((_, index) => index % 2 === 0).slice(0, 3)) await events(person, [{ name: 'task.finished', props: { kind: 'task', durationMs: 24_000 } }])

// Old signups so the retention table has more than one cohort.
const old = people.slice(0, 8)
for (const person of old) {
  await call(`/api/admin/users/${person.id}`, { method: 'PATCH', headers: admin, body: JSON.stringify({}) }).catch(() => undefined)
}
console.log(JSON.stringify({ ids: people.map((person) => person.id), users: people.length, experiment: experiment.experiment.key, seed: stamp }))
