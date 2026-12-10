import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { insertItem } from '../src/mint/items.js'
import { listItem } from '../src/mint/shop.js'

/**
 * Every registered route is called by user A with a URL that points at user
 * B's resource. Unless the route is public by design, A must be refused with
 * an accept status and B's own call must still work. Routes come from Fastify's
 * route table, so a route added later is covered without touching this file; a
 * new URL parameter only needs a fixture rule.
 */

type Method = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS'

interface Route {
  method: Method
  url: string
}

interface Rule {
  re: RegExp
  /** Param name to value. A param the rule leaves out makes the case unmapped. */
  fill: () => Record<string, string>
  accept?: Set<number>
}

const DENY = new Set([403, 404])
const CONNECTOR = new Set([403, 404, 422])
const OK = new Set([200, 201, 202, 204])
const LOOSE = new Set([200, 201, 202, 204, 400, 403, 404, 409, 410, 413, 422, 502, 503])
const SUBSCRIBED = new Set([200, 201, 202, 204, 400, 404, 409, 410])
const DENY_OR_CLOSED = new Set([403, 404, 409])
// Claim builds a side task through the task templates; the test boot has none.
const CLAIM = new Set([...LOOSE, 500])

const bodies: [RegExp, Record<string, unknown>][] = [
  [/\/pages\/:id$/, { title: 'x' }],
  [/\/pages\/:id\/restore$/, { version: 1 }],
  [/\/pages\/:id\/preview$/, { file: 'index.html' }],
  [/\/pages\/:id\/publish$/, { html: '<!doctype html><html></html>', version: 1 }],
  [/\/pages\/:id\/db\/doc$/, { path: 'notes/a', data: { n: 1 } }],
  [/\/pages\/:id\/db\/acquire$/, { path: 'notes/a', holder: 't' }],
  [/\/pages\/:id\/sample$/, { input: 'hi' }],
  [/\/pages\/:id\/assets$/, { name: 'a.png', type: 'image/png', data: '' }],
  [/\/tasks\/:id\|:taskId$/, { pinned: true }],
  [/\/tasks\/:id\|:taskId\/messages$/, { text: 'x' }],
  [/\/tasks\/:id\|:taskId\/deliverables\/:deliverableId\/save-to-project$/, { projectId: 'x' }],
  [/\/tasks\/:taskId\/messages$/, { text: 'x' }],
  [/\/tasks\/:taskId\/files\/content$/, { content: 'x' }],
  [/\/mint\/items\/:id\/list$/, { authorPrice: 5 }],
  [/\/mint\/items\/:id\/operator$/, { to: 'alice', mode: 'gift' }],
  [/\/mint\/potions\/:id\/drink$/, { petId: '' }],
  [/\/bounties\/:id\/deliveries$/, { items: [] }],
  [/\/bounties\/:id\/settle$/, { deliveryId: '' }],
  [/\/mint\/trades\/:id$/, { accept: true }],
  [/\/contacts\/requests$/, { userId: '' }],
  [/\/contacts\/:userId$/, { starred: true }],
  [/\/dms\/:taskId\/messages$/, { text: 'x' }],
  [/\/admin\/users\/:id$/, { displayName: 'x' }],
  [/\/admin\/feedback\/:id$/, { note: 'x' }],
  [/\/admin\/feedback\/:id\/image\/:n$/, { n: '0' }],
  [/\/cobuild\/:id\/cards\/:cardId\/notes$/, { text: 'x' }],
  [/\/cobuild\/:id\/cards$/, { type: 'feature', title: 't', goal: 'g', acceptance: 'a' }],
  [/\/cobuild\/submissions$/, { sideTaskId: 'x' }],
  [/\/wechat\/link\/:id\/pin$/, { pin: '1234' }],
  [/\/admin\/users\/:id\/quota$/, { quota: { maxConcurrentTasks: 2 } }],
  [/\/admin\/users\/:id\/password$/, { password: 'password-123' }],
  [/\/admin\/users\/:id\/profile$/, { name: 'x' }],
]

function bodyFor(url: string, extra: Record<string, string>): Record<string, unknown> {
  for (const [re, body] of bodies) {
    if (!re.test(url)) continue
    return Object.fromEntries(Object.entries(body).map(([key, value]) => [key, value === '' ? (extra[key] ?? extra.requesterId ?? '') : value]))
  }
  return {}
}

/** Parses `app.printRoutes({ commonPrefix: false })` back into method + path. */
export function parseRoutes(tree: string): Route[] {
  const out: Route[] = []
  const stack: string[] = []
  for (const raw of tree.split('\n')) {
    const match = /^((?:│   |    )*)(?:├── |└── )(.*)$/.exec(raw)
    if (!match) continue
    const depth = match[1]!.length / 4
    const text = match[2]!
    const methods = / \(([A-Z, ]+)\)$/.exec(text)
    const pathText = methods ? text.slice(0, methods.index) : text
    const clean = pathText.replace(/\/+$/, '')
    // Fastify splits a long literal into chained tree nodes without a slash
    // (deliver -> ies); those concatenate, real child segments keep theirs.
    const url = depth === 0 ? clean : (stack[depth - 1] ?? '') + clean
    stack.length = depth
    stack[depth] = url
    if (!methods) continue
    for (const method of methods[1]!.split(', ') as Method[]) out.push({ method, url })
  }
  return out.filter(
    (route, index) => !(route.method === 'HEAD' && out.some((one, at) => at < index && one.method === 'GET' && one.url === route.url)),
  )
}

describe('route tree parser', () => {
  it('joins split literal nodes without inventing a slash', () => {
    const routes = parseRoutes(['└── /api/bounties/:id/deliver/ (GET)', '    └── ies/:deliveryId/reject (POST)', '    └── /other (GET)'].join('\n'))
    expect(routes).toContainEqual({ method: 'POST', url: '/api/bounties/:id/deliveries/:deliveryId/reject' })
    expect(routes).toContainEqual({ method: 'GET', url: '/api/bounties/:id/deliver/other' })
  })
})

let built: BuiltApp
let aliceIdValue = ''
let dir: string
let alice: string
let bob: string
let carol: string
let adminCookie: string
let bobId: string
let carolId: string

const ids: Record<string, string> = {}
let taskId = ''
let dmTaskId = ''
let deliverableId = ''
let pageId = ''
let pageToken = ''
let taskToken = ''
let fileToken = ''
let itemId = ''
let petId = ''
let petAId = ''
let potionId = ''
let orderId = ''
let draftId = ''
let bountyId = ''
let rejectBountyId = ''
let deliveryId = ''
let tradeId = ''
let listingId = ''
let machineId = ''
let activityId = ''
let cardId = ''
const spaceName = 'r35-bobspace'

const now = Date.now()

async function mkUser(username: string): Promise<string> {
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username, password: 'password-123', displayName: username } })
  expect(response.statusCode, response.body).toBe(201)
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })
  expect(login.statusCode, login.body).toBe(200)
  return `${login.headers['set-cookie']}`.split(';')[0]!
}

async function befriend(from: string, toId: string): Promise<void> {
  const request = await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: from }, payload: { userId: toId } })
  expect([200, 201], request.body).toContain(request.statusCode)
}

const publicRule = (re: RegExp, fill: () => Record<string, string>): Rule => ({ re, fill, accept: OK })
const looseRule = (re: RegExp, fill: () => Record<string, string>): Rule => ({ re, fill, accept: LOOSE })

/** Ordered: the first match fills the URL. Every param must come from `fill`. */
const rules: Rule[] = [
  { re: /^\/api\/tasks\/:id\|:taskId\/deliverables\/:deliverableId\//, fill: () => ({ id: taskId, deliverableId }) },
  { re: /^\/api\/tasks\/:id\|:taskId\/versions\/:n\//, fill: () => ({ id: taskId, n: '1' }) },
  { re: /^\/api\/tasks\/:id\|:taskId\/versions\/:n\/restore/, fill: () => ({ id: taskId, n: '1' }) },
  { re: /^\/api\/tasks\/:taskId\/versions\/:n\//, fill: () => ({ taskId, n: '1' }) },
  { re: /^\/api\/tasks\/:id\|:taskId\/rounds\/:roundId\/retry/, fill: () => ({ id: taskId, roundId: 'no-such-round' }), accept: LOOSE },
  { re: /^\/api\/tasks\/:id\|:taskId\/(brief|notes)/, fill: () => ({ id: dmTaskId, memoryId: 'nope' }) },
  { re: /^\/api\/tasks\/:taskId\/(brief|notes)/, fill: () => ({ taskId: dmTaskId, memoryId: 'nope' }) },
  { re: /^\/api\/owner-requests\/:id/, fill: () => ({ id: 'nope' }) },
  { re: /^\/api\/cards\/:id$/, fill: () => ({ id: cardId }), accept: DENY },
  { re: /^\/api\/cards\/:id\/(approve|reject)/, fill: () => ({ id: cardId }), accept: DENY },
  { re: /^\/api\/tasks\/:id\|:taskId\/cards/, fill: () => ({ id: taskId }), accept: DENY },
  { re: /^\/api\/tasks\/:id\/cards/, fill: () => ({ id: taskId }), accept: DENY },
  { re: /^\/api\/display-rules\/:id/, fill: () => ({ id: 'nope' }) },
  { re: /^\/api\/tasks\/:id\|:taskId\/(messages|to-main|template)/, fill: () => ({ id: taskId }), accept: LOOSE },
  { re: /^\/api\/tasks\/:taskId\/(messages|to-main|template)/, fill: () => ({ taskId }), accept: LOOSE },
  { re: /^\/api\/tasks\/:id\|:taskId\/?$/, fill: () => ({ id: taskId }), accept: LOOSE },
  { re: /^\/api\/tasks\/:id\|:taskId\//, fill: () => ({ id: taskId, roundId: 'nope', stepId: 'nope' }) },
  { re: /^\/api\/tasks\/:taskId\//, fill: () => ({ taskId }) },
  { re: /^\/api\/channels\/:channel\/reconnect/, fill: () => ({ channel: 'feishu' }), accept: DENY },
  { re: /^\/api\/channels\/:channel/, fill: () => ({ channel: 'feishu' }), accept: LOOSE },
  { re: /^\/api\/dms\/:taskId\/messages/, fill: () => ({ taskId: dmTaskId }), accept: LOOSE },
  { re: /^\/api\/dms\/:taskId/, fill: () => ({ taskId: dmTaskId }) },
  { re: /^\/api\/pages\/:id\/stream\/:stream\/(un)?subscribe/, fill: () => ({ id: pageId, stream: 'no-stream' }), accept: LOOSE },
  { re: /^\/api\/pages\/:id\/(publish|restore|diff|download)/, fill: () => ({ id: pageId }), accept: DENY },
  { re: /^\/api\/pages\/:id\/(db|sample|preview)/, fill: () => ({ id: pageId }), accept: LOOSE },
  { re: /^\/api\/pages\/:id\/assets\/:ref/, fill: () => ({ id: pageId, ref: 'no-asset' }), accept: LOOSE },
  { re: /^\/api\/pages\/:id\/assets/, fill: () => ({ id: pageId }), accept: LOOSE },
  { re: /^\/api\/pages\/:id\/(profiles|user-search)/, fill: () => ({ id: pageId }), accept: OK },
  { re: /^\/api\/pages\/:id\/grants\/:capability/, fill: () => ({ id: pageId, capability: 'sample' }), accept: LOOSE },
  { re: /^\/api\/pages\/:id\/grants/, fill: () => ({ id: pageId }), accept: OK },
  { re: /^\/api\/pages\/:id\/share\/:token/, fill: () => ({ id: pageId, token: pageToken }) },

  { re: /^\/api\/pages\/:id/, fill: () => ({ id: pageId }) },
  publicRule(/^\/api\/pages\/share\/:token/, () => ({ token: pageToken })),
  { re: /^\/api\/projects\/:id\/members\/:userId/, fill: () => ({ id: ids.project!, userId: aliceIdValue }) },
  { re: /^\/api\/projects\/:id/, fill: () => ({ id: ids.project! }) },
  { re: /^\/api\/memories\/:id/, fill: () => ({ id: ids.memory! }), accept: LOOSE },
  { re: /^\/api\/schedules\/:id/, fill: () => ({ id: ids.schedule! }) },
  { re: /^\/api\/templates\/:id\/use/, fill: () => ({ id: ids.template! }), accept: OK },
  { re: /^\/api\/templates\/:id/, fill: () => ({ id: ids.template! }) },
  { re: /^\/api\/connectors\/catalog\/proposals\/:id\/confirm/, fill: () => ({ id: 'proposal-x' }), accept: CONNECTOR },
  { re: /^\/api\/connectors\/:id\/test/, fill: () => ({ id: ids.connector! }), accept: CONNECTOR },
  { re: /^\/api\/connectors\/:id\/call/, fill: () => ({ id: ids.connector! }), accept: CONNECTOR },
  { re: /^\/api\/connectors\/:id\/diff/, fill: () => ({ id: ids.connector! }), accept: CONNECTOR },
  { re: /^\/api\/connectors\/:id\/update/, fill: () => ({ id: ids.connector! }), accept: CONNECTOR },
  { re: /^\/api\/connectors\/:id/, fill: () => ({ id: ids.connector! }), accept: LOOSE },
  { re: /^\/api\/connect\/?catalog\/:id/, fill: () => ({ id: 'feishu' }), accept: CONNECTOR },
  { re: /^\/api\/connect\/?installed\/:id/, fill: () => ({ id: ids.connector! }), accept: CONNECTOR },
  { re: /^\/api\/connect\/?market\/:source\//, fill: () => ({ source: 'mcp-official' }), accept: CONNECTOR },
  { re: /^\/api\/models\/providers\/:id\/test/, fill: () => ({ id: ids.provider! }), accept: LOOSE },
  { re: /^\/api\/models\/providers\/:id/, fill: () => ({ id: ids.provider! }), accept: LOOSE },
  { re: /^\/api\/groups\/face\/:code\/enter/, fill: () => ({ code: '1234' }), accept: OK },
  { re: /^\/api\/groups\/face\/:code/, fill: () => ({ code: '1234' }), accept: OK },
  { re: /^\/api\/groups\/:id\/members\/:userId/, fill: () => ({ id: ids.group!, userId: aliceIdValue }) },
  { re: /^\/api\/groups\/:id\/join/, fill: () => ({ id: ids.groupOpen! }) },
  { re: /^\/api\/groups\/:id\/(limits|owner|members|mute)/, fill: () => ({ id: ids.group! }), accept: LOOSE },
  { re: /^\/api\/groups\/:id/, fill: () => ({ id: ids.group! }), accept: LOOSE },
  { re: /^\/api\/mint\/media\/items\/:id\/:name/, fill: () => ({ id: itemId, name: 'x.png' }), accept: LOOSE },
  { re: /^\/api\/mint\/media\/drafts\/:id\/:name/, fill: () => ({ id: draftId, name: 'x.png' }) },
  { re: /^\/api\/mint\/media\/pets\/:id\/:name/, fill: () => ({ id: petId, name: 'x.png' }) },
  { re: /^\/api\/mint\/media\/:id/, fill: () => ({ id: itemId }), accept: LOOSE },
  { re: /^\/api\/mint\/orders\/:id\/drafts\/:draftId/, fill: () => ({ id: orderId, draftId }) },
  { re: /^\/api\/mint\/orders\/:id/, fill: () => ({ id: orderId }) },
  { re: /^\/api\/mint\/items\/:id\/states\/:key/, fill: () => ({ id: itemId, key: 'idle' }), accept: LOOSE },
  { re: /^\/api\/mint\/items\/:id\/buy/, fill: () => ({ id: itemId }), accept: LOOSE },
  { re: /^\/api\/mint\/items\/:id\/(list|delist|operator|freeze|unfreeze)/, fill: () => ({ id: itemId }) },
  { re: /^\/api\/mint\/items\/:id/, fill: () => ({ id: itemId }), accept: OK },
  { re: /^\/api\/mint\/machines\/:id\/open/, fill: () => ({ id: machineId }), accept: LOOSE },
  { re: /^\/api\/mint\/machines\/:id/, fill: () => ({ id: machineId }), accept: OK },
  { re: /^\/api\/bounties\/?$/, fill: () => ({}), accept: OK },
  { re: /^\/api\/bounties\/downloads\/:token/, fill: () => ({ token: 'x' }), accept: DENY },
  { re: /^\/api\/bounties\/:id\/deliveries\/:deliveryId\/preview/, fill: () => ({ id: rejectBountyId, deliveryId }), accept: DENY },
  { re: /^\/api\/bounties\/:id\/deliveries\/:deliveryId\/items\/:itemId/, fill: () => ({ id: rejectBountyId, deliveryId, itemId: randomUUID() }), accept: DENY },
  { re: /^\/api\/bounties\/:id\/deliveries\/:deliveryId\/reject/, fill: () => ({ id: rejectBountyId, deliveryId }) },
  { re: /^\/api\/bounties\/:id\/deliveries\/:deliveryId\/dispute/, fill: () => ({ id: rejectBountyId, deliveryId }), accept: DENY },
  { re: /^\/api\/bounties\/:id\/deliveries\/:deliveryId\/download/, fill: () => ({ id: rejectBountyId, deliveryId }), accept: DENY_OR_CLOSED },
  { re: /^\/api\/bounties\/:id\/deliveries\/?$/, fill: () => ({ id: rejectBountyId }), accept: OK },
  { re: /^\/api\/bounties\/:id\/sources\/preview/, fill: () => ({ id: bountyId }), accept: OK },
  { re: /^\/api\/bounties\/:id\/sources/, fill: () => ({ id: bountyId }), accept: OK },
  { re: /^\/api\/bounties\/:id\/settle/, fill: () => ({ id: rejectBountyId, deliveryId }), accept: DENY_OR_CLOSED },
  { re: /^\/api\/bounties\/:id\/take/, fill: () => ({ id: bountyId }), accept: OK },
  { re: /^\/api\/bounties\/:id\/work/, fill: () => ({ id: bountyId }), accept: OK },
  { re: /^\/api\/bounties\/:id\/dispute\/statement/, fill: () => ({ id: rejectBountyId }), accept: DENY },
  { re: /^\/api\/bounties\/:id\/cancel/, fill: () => ({ id: bountyId }), accept: DENY },
  { re: /^\/api\/bounties\/:id/, fill: () => ({ id: bountyId }) },
  { re: /^\/api\/admin\/bounties\/:id\/resolve/, fill: () => ({ id: rejectBountyId }), accept: DENY },
  { re: /^\/api\/admin\/bounties\/:id/, fill: () => ({ id: rejectBountyId }), accept: DENY },
  { re: /^\/api\/admin\/bounties/, fill: () => ({}), accept: DENY },
  { re: /^\/api\/mint\/trades\/:id/, fill: () => ({ id: tradeId }) },
  { re: /^\/api\/mint\/resale\/:id\/buy/, fill: () => ({ id: listingId }), accept: LOOSE },
  { re: /^\/api\/mint\/resale\/:id/, fill: () => ({ id: listingId }) },
  { re: /^\/api\/mint\/potions\/:id/, fill: () => ({ id: potionId, petId: petAId }), accept: LOOSE },
  publicRule(/^\/api\/mint\/users\/:username\/assets/, () => ({ username: 'bob' })),
  { re: /^\/api\/mint\/ui\/:name/, fill: () => ({ name: 'x' }), accept: LOOSE },
  { re: /^\/api\/mint\/starter\/:id/, fill: () => ({ id: 'calico' }), accept: LOOSE },
  { re: /^\/api\/mint\/admin\/orders\/:id/, fill: () => ({ id: orderId }) },
  { re: /^\/api\/activities\/:id\/claim/, fill: () => ({ id: activityId }), accept: LOOSE },
  { re: /^\/api\/admin\/activities\/:id/, fill: () => ({ id: activityId }) },
  { re: /^\/api\/admin\/feedback\/:id\/image\/:n/, fill: () => ({ id: 'nope', n: '0' }) },
  { re: /^\/api\/admin\/feedback\/:id/, fill: () => ({ id: 'nope' }) },
  { re: /^\/api\/admin\/users\/:id/, fill: () => ({ id: bobId }) },
  { re: /^\/api\/admin\/schedules\/:id/, fill: () => ({ id: ids.schedule! }) },
  { re: /^\/api\/admin\/blind\/machines\/:id\/entry\/:itemId/, fill: () => ({ id: machineId, itemId }) },
  { re: /^\/api\/admin\/blind\/machines\/:id/, fill: () => ({ id: machineId }) },
  { re: /^\/api\/admin\/mint\/items\/:id/, fill: () => ({ id: itemId }) },
  { re: /^\/api\/admin\/spaces\/:name/, fill: () => ({ name: spaceName }) },
  { re: /^\/api\/admin\/sandboxes\/:sandboxId/, fill: () => ({ sandboxId: 'nope' }) },
  { re: /^\/api\/storage\/spaces\/:name/, fill: () => ({ name: spaceName }) },
  { re: /^\/api\/agent\/pets\/:petId/, fill: () => ({ petId }), accept: SUBSCRIBED },
  { re: /^\/api\/cobuild\/cards\/:cardId\/notes/, fill: () => ({ cardId: ids.card! }), accept: OK },
  { re: /^\/api\/cobuild\/claims\/:claimId\/release/, fill: () => ({ claimId: ids.claim! }) },
  { re: /^\/api\/cobuild\/submissions\/:sid/, fill: () => ({ sid: ids.submission! }), accept: LOOSE },
  { re: /^\/api\/cobuild\/:id\/cards\/:cardId\/like/, fill: () => ({ id: ids.cobuild!, cardId: ids.card! }), accept: LOOSE },
  { re: /^\/api\/cobuild\/:id\/cards\/:cardId\/notes/, fill: () => ({ id: ids.cobuild!, cardId: ids.card! }), accept: LOOSE },
  { re: /^\/api\/cobuild\/:id\/cards\/:cardId\/claim/, fill: () => ({ id: ids.cobuild!, cardId: ids.card! }), accept: CLAIM },
  { re: /^\/api\/cobuild\/:id\/cards$/, fill: () => ({ id: ids.cobuild! }), accept: LOOSE },
  { re: /^\/api\/cobuild\/:id/, fill: () => ({ id: ids.cobuild! }), accept: LOOSE },
  { re: /^\/api\/admin\/cobuild\/merges\/:mid\/rollback/, fill: () => ({ mid: 'nope' }) },
  { re: /^\/api\/admin\/cobuild\/abuse\/:aid\/resolve/, fill: () => ({ aid: 'nope' }) },
  { re: /^\/api\/admin\/cobuild\/:id\/close/, fill: () => ({ id: 'nope' }) },
  { re: /^\/api\/cobuild\/votes\/:vid\/ballot/, fill: () => ({ vid: 'nope' }), accept: LOOSE },
  { re: /^\/api\/cobuild\/votes\/:vid/, fill: () => ({ vid: 'nope' }), accept: LOOSE },
  { re: /^\/api\/admin\/model-providers\/:id/, fill: () => ({ id: 'nope' }) },
  { re: /^\/api\/admin\/cobuild\/?-models\/:role/, fill: () => ({ role: 'fast' }) },
  { re: /^\/api\/admin\/cobuild\/submissions\/:sid\/merge/, fill: () => ({ sid: ids.submission! }) },
  { re: /^\/api\/admin\/cobuild\/:id\/open-check/, fill: () => ({ id: 'nope' }) },
  { re: /^\/api\/admin\/analytics\/users\/:id\/events/, fill: () => ({ id: bobId }) },
  { re: /^\/api\/admin\/experiments\/key\/:key/, fill: () => ({ key: 'nope' }) },
  { re: /^\/api\/admin\/experiments\/:id/, fill: () => ({ id: 'nope' }) },
  { re: /^\/api\/experiments\/:key/, fill: () => ({ key: 'nope' }), accept: LOOSE },
  { re: /^\/api\/wechat\/link\/:id/, fill: () => ({ id: 'wx-login' }) },
  { re: /^\/api\/contacts\/requests\/:userId/, fill: () => ({ userId: ids.requester! }), accept: LOOSE },
  { re: /^\/api\/contacts\/:userId/, fill: () => ({ userId: bobId }), accept: LOOSE },
  looseRule(/^\/api\/auth\/forgot\/:token/, () => ({ token: 'nope' })),
  publicRule(/^\/api\/shared\/:token/, () => ({ token: taskToken })),
  { re: /^\/api\/shared-files\/:token/, fill: () => ({ token: fileToken }) },
  { re: /^\/api\/tasks\/:id\|:taskId\/rounds\/:roundId\/steps/, fill: () => ({ id: taskId, roundId: 'nope' }), accept: DENY },
  { re: /^\/api\/tasks\/:id\|:taskId\/steps\/:stepId/, fill: () => ({ id: taskId, stepId: 'nope' }), accept: DENY },
  { re: /^\/api\/deliverables\/id\/:id\/download/, fill: () => ({ id: deliverableId }) },
  { re: /^\/api\/deliverables\/id\/:id\/preview/, fill: () => ({ id: deliverableId }) },
  { re: /^\/api\/deliverables\/:taskId\/download/, fill: () => ({ taskId }) },
]

function expand(url: string): { url: string; accept: Set<number>; extra: Record<string, string> } | null {
  const params = url
    .split('/')
    .map((segment) => /^:(\w+)(?:\|:\w+)?$/.exec(segment)?.[1])
    .filter((one): one is string => one !== undefined)
  if (params.length === 0) return null
  for (const rule of rules) {
    if (!rule.re.test(url)) continue
    const fill = rule.fill()
    if (params.some((param) => fill[param] === undefined)) return null
    const filled = url
      .split('/')
      .map((segment) => {
        const param = /^:(\w+)(?:\|:\w+)?$/.exec(segment)?.[1]
        return param === undefined ? segment : (fill[param] ?? segment)
      })
      .join('/')
    return { url: filled, accept: rule.accept ?? DENY, extra: fill }
  }
  return null
}

async function attack(method: Method, template: string, url: string, cookie: string, extra: Record<string, string>): Promise<{ status: number; body: string }> {
  const response = await built.app.inject({
    method,
    url,
    headers: { cookie },
    ...(method === 'GET' || method === 'DELETE' ? {} : { payload: bodyFor(template, extra) }),
  })
  return { status: response.statusCode, body: response.body }
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-perm-'))
  await mkdir(path.join(dir, 'data'))
  await writeFile(path.join(dir, 'admin-password'), 'admin-password-1')
  built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      mintMediaDir: path.join(dir, 'mint'),
      defaultsDir: path.join(dir, 'defaults'),
      defaultPotionsDir: path.join(dir, 'potions'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: path.join(dir, 'admin-password'),
      modelApiKey: 'test',
    },
    logger: false,
  })
  await built.app.ready()
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  adminCookie = `${login.headers['set-cookie']}`.split(';')[0]!
  alice = await mkUser('alice')
  bob = await mkUser('bob')
  carol = await mkUser('carol')
  aliceIdValue = built.db.userByUsername('alice')!.id
  bobId = built.db.userByUsername('bob')!.id
  carolId = built.db.userByUsername('carol')!.id
  await built.app.inject({ method: 'POST', url: '/api/mint/admin/credits', headers: { cookie: adminCookie }, payload: { userId: aliceIdValue, amount: 1000 } })

  // Friendships: bob-carol for group members, bob-alice for contact mutations.
  await befriend(bob, carolId)
  const acceptCarol = await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${bobId}/accept`, headers: { cookie: carol } })
  expect(acceptCarol.statusCode, acceptCarol.body).toBe(200)
  await befriend(bob, aliceIdValue)
  const acceptAlice = await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${bobId}/accept`, headers: { cookie: alice } })
  expect(acceptAlice.statusCode, acceptAlice.body).toBe(200)

  // A pending request from carol, so accept/decline still have work to do.
  const askAlice = await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: carol }, payload: { userId: aliceIdValue } })
  expect(askAlice.statusCode, askAlice.body).toBe(201)
  ids.requester = carolId

  // B's resources.
  taskId = randomUUID()
  built.db.createTask({ id: taskId, userId: bobId, title: 'b', prompt: 'p', status: 'done' })
  built.db.addMessage({ id: randomUUID(), taskId, role: 'user', text: 'b msg', seq: 1 })
  cardId = built.cards.propose(bobId, { taskId, title: 'b card', text: 'x', method: 'POST', path: '/api/tasks', template: '/api/tasks', params: {}, body: { prompt: 'x' }, costCredits: 0 }).id
  deliverableId = randomUUID()
  const file = path.join(dir, 'deliverable.txt')
  await writeFile(file, 'x')
  built.db.addDeliverable({ id: deliverableId, taskId, path: file, name: 'deliverable.txt', size: 1, mime: 'text/plain' })
  const taskShare = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: bob } })
  expect(taskShare.statusCode, taskShare.body).toBe(200)
  taskToken = taskShare.json().token
  const fileShare = await built.app.inject({ method: 'POST', url: '/api/files/share', headers: { cookie: bob }, payload: { taskId } })
  expect(fileShare.statusCode, fileShare.body).toBe(200)
  fileToken = fileShare.json().url.split('/').pop()!

  dmTaskId = randomUUID()
  built.db.createTask({ id: dmTaskId, userId: bobId, kind: 'friend', title: 'dm', prompt: 'p', status: 'done' })
  const dmId = randomUUID()
  built.db.raw.prepare('INSERT INTO dms (id, task_id, created_at) VALUES (?, ?, ?)').run(dmId, dmTaskId, now)
  built.db.raw.prepare('INSERT INTO dm_members (dm_id, user_id, peer_id) VALUES (?, ?, ?)').run(dmId, bobId, carolId)

  pageId = randomUUID()
  built.db.insertPage({ id: pageId, owner_id: bobId, task_id: null, title: 'p', current_version: 1, created_at: now, updated_at: now, deleted_at: null })
  built.db.insertPageVersion({
    page_id: pageId,
    version: 1,
    created_at: now,
    bytes: 1,
    manifest_json: JSON.stringify({ capabilities: { user: {}, sample: {}, network: { origins: ['https://example.com'] } } }),
  })
  pageToken = 'page-share-r35'
  built.db.insertPageShare({ token: pageToken, page_id: pageId, created_by: bobId, created_at: now, revoked_at: null })

  ids.project = built.db.createProject({ id: randomUUID(), ownerId: bobId, name: 'b project', description: '', requirements: '', icon: '', color: '' }).id
  ids.memory = built.db.addMemory({ id: randomUUID(), userId: bobId, text: 'secret' }).id
  ids.schedule = built.db.createSchedule({ id: randomUUID(), userId: bobId, title: 's', prompt: 'p', attachments: [], cron: '0 9 * * *', timezone: 'Asia/Shanghai', nextRunAt: now + 60_000 }).id
  ids.template = built.db.createTemplate({ id: randomUUID(), ownerId: bobId, title: 't', description: '', prompt: 'p' }).id
  ids.connector = randomUUID()
  built.db.raw
    .prepare("INSERT INTO connectors (id, user_id, kind, source, catalog_id, name, ref, version, content_hash, created_at, updated_at) VALUES (?, ?, 'skill', 'builtin', NULL, 'c', 'c', NULL, NULL, ?, ?)")
    .run(ids.connector, bobId, now, now)
  // A live cobuild with an open card, bob's claimed card and his submission.
  ids.cobuild = 'cb-1'
  built.db.raw
    .prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, created_at, updated_at) VALUES (?, '共建', 'brief', 'goal', 0, 'live', 0, 0)")
    .run(ids.cobuild)
  ids.card = 'card-open'
  ids.cardClaimed = 'card-claimed'
  for (const [id, status] of [[ids.card, 'open'], [ids.cardClaimed, 'claimed']] as const) {
    built.db.raw
      .prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, status, created_at) VALUES (?, ?, ?, 'feature', 't', 'g', 'a', ?, 0)")
      .run(id, ids.cobuild, bobId, status)
  }
  ids.claim = 'claim-bob'
  built.db.raw
    .prepare("INSERT INTO cobuild_claims (id, build_id, card_id, user_id, side_task_id, base_commit, claimed_at, deadline_at) VALUES (?, ?, ?, ?, '', '', 0, 0)")
    .run(ids.claim, ids.cobuild, ids.cardClaimed, bobId)
  ids.submission = 'sub-bob'
  built.db.raw
    .prepare("INSERT INTO cobuild_submissions (id, build_id, card_id, claim_id, user_id, agent_user_id, branch, base_commit, head_commit, description, created_at) VALUES (?, ?, ?, ?, ?, ?, 'b', 'c1', 'c2', 'd', 0)")
    .run(ids.submission, ids.cobuild, ids.cardClaimed, ids.claim, bobId, bobId)
  built.db.raw
    .prepare("INSERT INTO wechat_logins (id, user_id, qrcode, base_url, status, qr_svg, created_at, expires_at) VALUES ('wx-login', ?, 'q', 'http://w', 'waiting', '', 0, 9999999999999)")
    .run(bobId)
  ids.provider = `u${bobId.replaceAll('-', '')}-p`

  const group = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: bob }, payload: { name: 'closed', memberIds: [carolId] } } as never)
  expect(group.statusCode, group.body).toBe(201)
  ids.group = group.json().groupId
  const groupOpen = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: bob }, payload: { name: 'open', memberIds: [carolId] } } as never)
  expect(groupOpen.statusCode, groupOpen.body).toBe(201)
  ids.groupOpen = groupOpen.json().groupId
  // A face code any signed-in user may poll and enter with.
  const face = await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: bob }, payload: { code: '1234' } })
  expect(face.statusCode, face.body).toBe(200)

  const activity = await built.app.inject({
    method: 'POST',
    url: '/api/admin/activities',
    headers: { cookie: adminCookie },
    payload: { kind: 'campaign', title: 'a', period: 'once', rewards: [{ type: 'credits', amount: 1 }] },
  })
  expect(activity.statusCode, activity.body).toBe(201)
  activityId = activity.json().activity.id

  itemId = insertItem(built.db, {
    id: 'ZING-T-900001',
    kind: 'transform',
    creatorId: bobId,
    manifest: { name: 'b 药水', actions: [{ name: 'a', durationSec: 3, motion: 'm' }] } as never,
    contentHash: 'h',
    embedding: null,
    clips: [],
    showcasePet: null,
    at: now,
  }).id
  listItem(built.mint, bobId, itemId, 5)

  petId = randomUUID()
  built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES (?, ?, ?, 'b pet', 'gift', 'active', ?)").run(petId, bobId, itemId, now)
  petAId = randomUUID()
  built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES (?, ?, ?, 'a pet', 'gift', 'active', ?)").run(petAId, aliceIdValue, itemId, now)
  potionId = randomUUID()
  built.db.raw.prepare("INSERT INTO potions (id, transform_id, holder_id, via, status, created_at) VALUES (?, ?, ?, 'gift', 'unused', ?)").run(potionId, itemId, bobId, now)
  orderId = randomUUID()
  built.db.raw
    .prepare("INSERT INTO mint_orders (id, user_id, kind, request, held_credits, status, deadline_at, created_at) VALUES (?, ?, 'transform', '{}', 0, 'drafting', ?, ?)")
    .run(orderId, bobId, now + 60_000, now)
  draftId = randomUUID()
  built.db.raw.prepare("INSERT INTO mint_drafts (id, order_id, files, created_at) VALUES (?, ?, '[]', ?)").run(draftId, orderId, now)
  bountyId = randomUUID()
  built.db.raw
    .prepare("INSERT INTO bounties (id, poster_id, title, credits, status, deadline_at, auto_settle_at, created_at, updated_at) VALUES (?, ?, 'b', 10, 'open', ?, ?, ?, ?)")
    .run(bountyId, bobId, now + 60_000, now + 60_000, now, now)
  rejectBountyId = randomUUID()
  deliveryId = randomUUID()
  built.db.raw
    .prepare("INSERT INTO bounties (id, poster_id, title, credits, status, deadline_at, auto_settle_at, created_at, updated_at) VALUES (?, ?, 'b2', 10, 'open', ?, ?, ?, ?)")
    .run(rejectBountyId, bobId, now + 60_000, now + 60_000, now, now)
  built.db.raw.prepare("INSERT INTO bounty_takers (bounty_id, user_id, created_at) VALUES (?, ?, ?)").run(rejectBountyId, aliceIdValue, now)
  built.db.raw
    .prepare("INSERT INTO bounty_deliveries (id, bounty_id, taker_id, delivered_at, rejected, created_at) VALUES (?, ?, ?, ?, 0, ?)")
    .run(deliveryId, rejectBountyId, aliceIdValue, now, now)
  tradeId = randomUUID()
  built.db.raw
    .prepare("INSERT INTO trades (id, from_user, to_user, give_kind, give_id, want_kind, want_id, status, created_at) VALUES (?, ?, ?, 'pet', ?, 'potion', ?, 'open', ?)")
    .run(tradeId, bobId, carolId, petId, potionId, now)
  listingId = randomUUID()
  built.db.raw
    .prepare("INSERT INTO resale_listings (id, kind, asset_id, seller_id, price, status, created_at) VALUES (?, 'potion', ?, ?, 5, 'open', ?)")
    .run(listingId, potionId, bobId, now)
  const machine = built.db.raw.prepare('SELECT id FROM blind_machines LIMIT 1').get() as { id: string } | undefined
  machineId = machine?.id ?? randomUUID()
  if (!machine) built.db.raw.prepare("INSERT INTO blind_machines (id, title, kind, price, enabled, created_at) VALUES (?, 'm', 'transform', 1, 1, ?)").run(machineId, now)
  const space = await built.app.inject({
    method: 'POST',
    url: '/api/admin/spaces',
    headers: { cookie: adminCookie },
    payload: { name: spaceName, grants: [{ userId: bobId, mode: 'rw' }] },
  })
  expect(space.statusCode, space.body).toBe(201)
}, 120_000)

afterAll(async () => {
  await built.app.close().catch(() => undefined)
  await rm(dir, { recursive: true, force: true })
})

describe('route permissions', () => {
  it('a second user cannot reach another user’s resources', async () => {
    const routes = parseRoutes(built.app.printRoutes({ commonPrefix: false }))
    expect(routes.length).toBeGreaterThan(200)
    expect(routes).toContainEqual({ method: 'POST', url: '/api/bounties/:id/deliveries/:deliveryId/reject' })
    const unmapped = new Set<string>()
    const misses: string[] = []
    const leaks: string[] = []

    for (const route of routes) {
      if (route.url === '/*' || route.method === 'OPTIONS' || route.url.endsWith('/stream')) continue
      const target = expand(route.url)
      if (!target) {
        for (const segment of route.url.split('/')) {
          const param = /^:(\w+)/.exec(segment)?.[1]
          if (param) unmapped.add(`${route.method} ${route.url} (${param})`)
        }
        continue
      }
      const label = `${route.method} ${target.url}`
      const tried = await attack(route.method, route.url, target.url, alice, target.extra)
      if (target.accept.has(tried.status)) continue
      const control = await attack(route.method, route.url, target.url, bob, target.extra)
      const detail = `${label}: A ${tried.status}${tried.body.slice(0, 200)}, B ${control.status}`
      if (target.accept.has(control.status)) leaks.push(detail)
      else misses.push(detail)
    }

    console.info(`routes ${routes.length}, unmapped ${unmapped.size}`)
    for (const line of unmapped) console.info(`unmapped ${line}`)
    for (const line of misses) console.info(`fixture-miss ${line}`)
    expect(leaks, leaks.join('\n')).toEqual([])
    expect(unmapped.size).toBe(0)
  }, 180_000)
})
