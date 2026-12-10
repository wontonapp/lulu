import { createHash, randomUUID, X509Certificate } from 'node:crypto'
import { constants, createReadStream, createWriteStream, readdirSync } from 'node:fs'
import { open as openFile } from 'node:fs/promises'
import https from 'node:https'
import { checkServerIdentity, rootCertificates } from 'node:tls'
import { chmod, mkdir, readFile, realpath, rm, stat, statfs } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'


import { fromNodeHeaders } from 'better-auth/node'

import { HUMAN_BUTTONS, TOOLS, USERNAME_PATTERN, USERNAME_RULE, notificationTarget, type AnyCellarEvent, type EventPayloads, type NotificationSource, type TaskStatus } from '@cellar/shared'
import websocket from '@fastify/websocket'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { WebSocket } from 'ws'

import { ACTION_TAG, registerOpenApi, siteActionsDocument } from './site-actions/openapi.js'
import { CardService } from './site-actions/cards.js'
import { registerCards } from './site-actions/routes.js'
import { Accounts, SESSION_COOKIE, quotaOf, toSessionUser, type SessionUser, type SignedIn } from './auth.js'
import { loadConfig, taskWallMs, type ApiConfig, type Quota } from './config.js'
import { ViewingMap } from './viewing.js'
import { isValidTimezone } from './clock.js'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { Db, type ChatRow, type MemoryRow, type OwnerRequestRow, type ScheduleRow, type TaskRow, type TemplateRow, type UserRow } from './db.js'
import { DirectAccess } from './direct.js'
import { readLanDnsState } from './lan-dns-status.js'
import { reactionsByMessage } from './reactions.js'
import { EventLog } from './eventlog.js'
import { ExecClient, ExecUnavailable } from './exec.js'
import { Metrics } from './metrics.js'
import { Analytics } from './analytics/service.js'
import { trackRoutes } from './analytics/routes.js'
import { Experiments } from './analytics/experiments.js'
import { analyticsAdminRoutes } from './analytics/admin-routes.js'
import { Notifier } from './notify.js'
import { Paths, openRegularInside } from './paths.js'
import { pageRoutes as pageCapabilityRoutes } from './pages/routes.js'
import { PageStreams } from './pages/stream.js'
import { projectRoutes } from './projects.js'
import { pageRoutes } from './pages.js'
import { Friends } from './friends/service.js'
import { Dms } from './friends/dm.js'
import { cardOf, portraitOf } from './friends/card.js'
import { friendRoutes } from './friends/routes.js'
import { Groups } from './groups/service.js'
import { groupRoutes } from './groups/routes.js'
import { Activities } from './activity/service.js'
import { activityRoutes } from './activity/routes.js'
import { ensureCobuildOfficial } from './cobuild/official.js'
import { Cobuild } from './cobuild/service.js'
import { Checks } from './cobuild/checks.js'
import { Merger } from './cobuild/merge.js'
import { Votes } from './cobuild/votes.js'
import { Reports } from './cobuild/reports.js'
import { Abuse } from './cobuild/abuse.js'
import { OfficialModels } from './cobuild/official-models.js'
import { cobuildRoutes } from './cobuild/routes.js'
import { cobuildModelRoutes } from './cobuild/model-routes.js'
import { AgentActivity } from './agent-activity.js'
import { AgentSteps, stepVisibleTo } from './agent-steps/service.js'
import { collectNeedles, extractSecrets } from './connectors/redact.js'
import { containsSecret } from './memory.js'
import { ContextBudget, type Summarizer } from './context.js'
import type { MemoryExtractor } from './memory-extract.js'
import { Heartbeat, validQuietHours } from './heartbeat.js'
import { AgentStateTracker } from './agent-state.js'
import { sessionClearHeaders } from './session-cookies.js'
import { hasItemFile, itemById, parseManifest, PORTRAIT_ALPHA_SMALL } from './mint/items.js'
import { alphaPortrait, mediaUrl } from './mint/media.js'
import { UsageLedger } from './usage.js'
import { Mint } from './mint/service.js'
import type { MintOptions } from './mint/service.js'
import { bountyRoutes } from './bounties/routes.js'
import { cleanupBounties } from './bounties/service.js'
import { nextBountyWake } from './bounties/schedule.js'
import { mintRoutes } from './mint/routes.js'
import { blindRoutes } from './mint/blind-routes.js'
import { ensureBlindMachines } from './mint/blind-seed.js'
import { frames } from './mint/blind.js'
import { mintReadRoutes } from './mint/routes-read.js'
import { backfillActivePets, reconcileReuse } from './mint/pets.js'
import { adminAuditRoutes } from './mint/admin-audit.js'
import { orderEventRoutes } from './mint/order-events.js'
import { HealthPool } from './gen/pool.js'
import { H3Backend } from './gen/h3.js'
import { OpenAIImagesBackend } from './gen/openai-images.js'
import { LocalImageGenProvider } from './imagegen/local.js'
import { ImageGenService } from './imagegen/service.js'
import type { ImageBackend } from './gen/image.js'
import { MintMedia } from './gen/media.js'
import { GenScheduler } from './gen/scheduler.js'
import { Defaults } from './gen/defaults.js'
import { sweepGenLeftovers } from './gen/sweep.js'
import { genRoutes } from './gen/routes.js'
import { AgentPipeline } from './mint/agent/pipeline.js'
import { MagpieMintAgent, type MintAgentModel } from './mint/agent/model.js'
import type { VideoBackend } from './gen/types.js'
import type { GenBackendConfig, ImageBackendConfig } from './config.js'
import { PreviewPublisher } from './preview.js'
import { QuotaService } from './quota.js'
import { assertNameAllowed } from './names.js'
import { quotaRoutes } from './quota-routes.js'
import { previewOriginFor } from './preview-request.js'
import { publicStatus } from './public-cert.js'
import { Pusher } from './push.js'
import { Scheduler, nextRunFor, tooFrequent } from './scheduler.js'
import { ensureBuiltinTemplates } from './templates.js'
import { assertTimezone, parseCron } from './cron.js'
import multipart from '@fastify/multipart'
import { openRoot, relativeInside, safeFilename, snapshotTask, Storage, sweepPreviewCache } from '@atelier/storage'
import { storageRoutes } from './storage/index.js'
import { HttpError, TaskManager, normalizeUpload, parseUploads } from './tasks.js'
import { FeedbackStore, type FeedbackRow, type FeedbackStatus } from './feedback/store.js'
import { DueTimer } from './due-timer.js'
import { UserEvents, type UserEventKind, type UserEventPayloads } from './user-events.js'
import { heicJpeg, heicPreview, sniffImage } from './media.js'
import { prepareContent } from './content-headers.js'
import { addDailyUpload, assertDailyUpload } from './upload/daily.js'
import { digest, finishUpload } from './upload/finish.js'
import { hasUploadTemps, sweepParts, sweepTus } from './upload/cleanup.js'
import { renderDocumentPage } from './office-pages.js'
import { PROFILE_LIMITS } from './profile.js'
import { isPublicAddress, validateWebhook, WebhookError } from './webhook.js'
import { Takeovers } from './takeover.js'
import { streamUserExport } from './export.js'
import { ConnectorCrypto, parseKey } from './connectors/crypto.js'
import { ConnectorEgress } from './connectors/egress.js'
import { McpRuntime } from './connectors/mcp.js'
import { ConnectorService } from './connectors/service.js'
import { ConnectorError } from './connectors/types.js'
import { migrateConnectorSecrets } from './connectors/migrate-secrets.js'
import { ConnectorStore } from './connectors/store.js'
import { ModelService } from './models/service.js'
import { MagpieClient } from './magpie.js'
import { ModelStore } from './models/store.js'
import { HistoryService } from './history/service.js'
import { modelRoutes } from './models/routes.js'
import { connectorRoutes } from './connectors/routes.js'
import { speechStyleRoutes } from './speech-style/routes.js'
import { SpeechStyleService } from './speech-style/service.js'
import { wechatRoutes } from './wechat/routes.js'
import { connectRoutes } from './connect/routes.js'
import { parseWebhooks, platformOf, serializeWebhooks, webhookTargets } from './connect/webhooks.js'
import { voiceRoutes } from './voice/routes.js'
import { VoiceService } from './voice/service.js'
import { WechatService } from './wechat/service.js'
import { Outbound, serializeDelivery } from './outbound/service.js'
import { OutboundStore } from './outbound/store.js'
import { DeliveryWorker } from './outbound/worker.js'
import type { DeliveryRow } from './outbound/store.js'
import { startFollowUps } from './suggest/followup/subscriber.js'
import type { FollowUpService } from './suggest/followup/service.js'
import { ChannelHub } from './channels/service.js'
import { channelRoutes } from './channels/routes.js'
import { ChannelError } from './channels/types.js'
import type { ChannelName, ChannelState, ChannelTransport, InboundMessage } from './channels/types.js'
import { FeishuTransport, larkPort } from './feishu/client.js'
import { WecomTransport, aibotPort } from './wecom/client.js'

import { onboardingRoutes } from './onboarding.js'
import { displayRuleRoutes } from './display/routes.js'

export interface BuildOptions {
  config?: Partial<ApiConfig>
  db?: Db
  log?: EventLog
  context?: ContextBudget
  contextSummarizer?: Summarizer
  /** Model call behind idle conversation-end memory extraction (tests inject). */
  memoryExtractor?: MemoryExtractor
  exec?: ExecClient
  paths?: Paths
  preview?: PreviewPublisher
  storage?: Storage
  push?: Pusher
  metrics?: Metrics
  analytics?: Analytics
  experiments?: Experiments
  tasks?: TaskManager
  mint?: MintOptions
  /** Tests swap adapters and the model; production keeps the defaults. */
  backendFactory?: (config: GenBackendConfig) => VideoBackend
  imageBackendFactory?: (config: ImageBackendConfig) => ImageBackend
  agent?: MintAgentModel
  /** Tests move the generation clock; production uses wall time. */
  now?: () => number
  logger?: false | object
  /** Test override for how long channel_send waits for its first result. */
  sendWaitMs?: number
  /** Tests replace the SDK transports; undefined leaves a channel unconfigured. */
  channelFactory?: (channel: ChannelName, onMessage: (message: InboundMessage) => void, onState: (state: ChannelState, error: string | null) => void) => ChannelTransport | undefined
}

export interface BuiltApp {
  app: FastifyInstance
  announceRestart: () => Promise<void>
  db: Db
  cards: CardService
  tasks: TaskManager
  config: ApiConfig
  scheduler: Scheduler
  notifier: Notifier
  push: Pusher
  exec: ExecClient
  preview: PreviewPublisher
  mint: Mint
  activities: Activities
  agentActivity: AgentActivity
  steps: AgentSteps
  usage: UsageLedger
  context: ContextBudget
  quota: QuotaService
  heartbeat: Heartbeat
  direct: DirectAccess
  agentState: AgentStateTracker
  auth: Accounts
  log: EventLog
  genScheduler: GenScheduler
  imagePool: HealthPool<ImageBackendConfig, ImageBackend>
  media: MintMedia
  defaults: Defaults
  connectors: ConnectorService
  speech: SpeechStyleService
  pageStreams: PageStreams
  siteCall: (userId: string, input: { method: 'GET'; url: string }) => Promise<{ statusCode: number; body: unknown }>
  connectorStore: ConnectorStore
  models: ModelService
  modelStore: ModelStore
  analytics: Analytics
  experiments: Experiments
  wechat: WechatService
  cobuild: Cobuild
  suggestFollowUps: FollowUpService
  merger: Merger
  votes: Votes
  reports: Reports
  checks: Checks
  officialModels: OfficialModels
  deliveryWorker: DeliveryWorker
  outbound: Outbound
  outboundStore: OutboundStore
  userEvents: UserEvents
  channels: ChannelHub
}

const HEARTBEAT_MS = 10_000
const MAX_PROMPT = 16_000
const MAX_MESSAGE = 16_000

const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
}

function clampInt(raw: unknown, fallback: number, max: number): number {
  const value = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN
  if (!Number.isFinite(value) || value < 1) return fallback
  return Math.min(Math.floor(value), max)
}

function optionalString(raw: unknown, max: number): string | undefined {
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim().slice(0, max) : undefined
}

/** Experimental switches a user may carry; unknown keys are dropped on read. */
const EXPERIMENT_KEYS = ['read-water'] as const

/** The stored experiment JSON, narrowed to known boolean switches. */
function experimentsOf(raw: string | null | undefined): Record<string, boolean> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw ?? '{}')
  } catch {
    return {}
  }
  const source = (parsed ?? {}) as Record<string, unknown>
  const out: Record<string, boolean> = {}
  for (const key of EXPERIMENT_KEYS) if (typeof source[key] === 'boolean') out[key] = source[key] as boolean
  return out
}

function rowUser(user: SessionUser, notifyWebhook: string | null = null, experiments = '{}') {
  // Old clients read one URL; a single channel keeps that shape, several go null.
  const only = notifyWebhook ? webhookTargets(notifyWebhook) : []
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    ...(user.systemKind ? { systemKind: user.systemKind } : {}),
    quota: user.quota,
    notifyWebhook: only.length === 1 ? only[0]!.url : null,
    experiments: experimentsOf(experiments),
  }
}

function jsonStrings(raw: string | undefined): string[] {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function quotaFrom(body: unknown, fallback: Quota): Quota {
  const raw = (body ?? {}) as Record<string, unknown>
  const pick = (key: keyof Quota): number => {
    const value = raw[key]
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback[key]
  }
  return {
    maxConcurrentTasks: Math.min(pick('maxConcurrentTasks'), 32),
    maxStorageBytes: pick('maxStorageBytes'),
    maxCpu: Math.min(pick('maxCpu'), 64),
    maxMemoryMb: Math.min(pick('maxMemoryMb'), 262_144),
  }
}

/** Where a request came from: a LAN listener, the relay from the office, or elsewhere. */
import { classifySource, type Source } from './source.js'

const isLoopback = (address: string | undefined): boolean =>
  address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'

export async function buildApp(options: BuildOptions = {}): Promise<BuiltApp> {
  const config: ApiConfig = { ...loadConfig(), ...options.config }
  // A test that points `dataDir` somewhere else expects the files derived from
  // it to move too; `loadConfig` computed them from the original directory.
  if (options.config?.dataDir !== undefined) {
    const dir = config.dataDir
    config.dbPath = options.config.dbPath ?? path.join(dir, 'atelier.db')
    config.artifactsDir = options.config.artifactsDir ?? path.join(dir, 'artifacts')
    config.previewMapPath = options.config.previewMapPath ?? path.join(dir, 'previews.json')
    config.echoCertPath = options.config.echoCertPath ?? path.join(dir, 'tls/fullchain.pem')
    config.edgeSecretPath = options.config.edgeSecretPath ?? path.join(dir, 'run/edge.key')
    config.directTlsDir = options.config.directTlsDir ?? path.join(dir, 'tls-lan')
    config.connectorsAclDir = options.config.connectorsAclDir ?? path.join(dir, 'egress/connector-acl')
    config.mintMediaDir = options.config.mintMediaDir ?? path.join(dir, 'mint')
    config.mintCacheDir = options.config.mintCacheDir ?? path.join(dir, 'mint-cache')
  }
  // Tests hand in nested temp dirs; boot files land here before any mkdir.
  mkdirSync(config.dataDir, { recursive: true, mode: 0o777 })
  const db = options.db ?? new Db(config.dbPath, path.join(config.dataDir, 'events'))
  const feedback = new FeedbackStore(db.raw)
  const userEvents = new UserEvents()
  const emitUser = <K extends UserEventKind>(userId: string, kind: K, payload: UserEventPayloads[K]): void => {
    userEvents.publish(userId, kind, payload)
  }
  /** A source id only while the reader can still open that group or still-friended DM. */
  const visibleSource = (userId: string, groupId: string | null, dmId: string | null): NotificationSource | null => {
    if (groupId) return db.groupById(groupId) && db.groupMember(groupId, userId) ? { type: 'group', id: groupId } : null
    if (!dmId) return null
    const dm = db.dmById(dmId)
    const member = dm ? db.dmMember(dm.id, userId) : undefined
    const peer = member ? db.user(member.peer_id) : undefined
    if (!dm || !member || !peer || peer.disabled === 1) return null
    if (db.contact(userId, member.peer_id)?.status !== 'accepted' || db.contact(member.peer_id, userId)?.status !== 'accepted') return null
    return { type: 'dm', id: dm.id, taskId: dm.task_id }
  }
  /** Who may still see this task: joined group members, still-friended members, or the owner. */
  const taskRecipients = (taskId: string): string[] => {
    const task = db.task(taskId)
    if (!task) return []
    const group = db.groupByTask(taskId)
    if (group) return db.groupMembers(group.id, true).map((member) => member.user_id)
    const dm = db.dmByTask(taskId)
    if (dm) {
      const members = db.raw.prepare('SELECT user_id, peer_id FROM dm_members WHERE dm_id = ?').all(dm.id) as unknown as { user_id: string; peer_id: string }[]
      return members.filter((member) => db.contact(member.user_id, member.peer_id)?.status === 'accepted').map((member) => member.user_id)
    }
    return [task.user_id]
  }
  const streams = new Map<string, Set<{ sessionId: string | null; close: () => void; evict: () => void; restart: (done: () => void) => void }>>()
  // Ten tabs open two streams each; leave room for a phone, a PWA and reconnects.
  const MAX_STREAMS_PER_USER = 64
  const registerStream = (userId: string, sessionId: string | null, close: () => void, evict: () => void = close, restart: (done: () => void) => void = (done) => done()): (() => void) => {
    const set = streams.get(userId) ?? new Set()
    streams.set(userId, set)
    // A pile of stale tabs must not multiply heartbeats and buffers forever.
    if (set.size >= MAX_STREAMS_PER_USER) set.values().next().value?.evict()
    const entry = { sessionId, close, evict, restart }
    set.add(entry)
    return () => {
      set.delete(entry)
      if (set.size === 0) streams.delete(userId)
    }
  }
  /** Drops every open stream of a user (account disabled or deleted). */
  const closeStreams = (userId: string): void => {
    for (const entry of [...(streams.get(userId) ?? [])]) entry.close()
  }
  /** Drops the streams opened by one ended session. */
  const closeSessionStreams = (userId: string, sessionId: string): void => {
    for (const entry of [...(streams.get(userId) ?? [])]) {
      if (entry.sessionId === sessionId) entry.close()
    }
  }
  db.onNotification = (row) => {
    if (!db.open) return
    emitUser(row.user_id, 'notification', { id: row.id, kind: row.kind })
    if (row.kind.startsWith('friend_')) emitUser(row.user_id, 'contacts', {})
    if (row.kind.startsWith('group_') && row.group_id) emitUser(row.user_id, 'groups', {})
    if (row.kind.startsWith('schedule_')) emitUser(row.user_id, 'schedules', {})
    if (row.kind.startsWith('mint') || row.kind.startsWith('potion_') || row.kind.startsWith('blind_')) emitUser(row.user_id, 'pets', {})
    if (row.kind === 'owner_ask' || row.kind === 'owner_safety') {
      emitUser(row.user_id, 'agent', {})
      if (row.task_id) emitUser(row.user_id, 'task', { taskId: row.task_id })
    }
  }
  db.onTaskStatus = (taskId) => {
    if (!db.open) return
    emitAdmins()
    const task = db.task(taskId)
    if (!task) return
    const dm = db.dmByTask(taskId)
    const group = db.groupByTask(taskId)
    for (const userId of taskRecipients(taskId)) {
      emitUser(userId, 'tasks', {})
      emitUser(userId, 'task', { taskId })
      emitUser(userId, 'agent', {})
      if (dm) {
        emitUser(userId, 'dms', {})
        emitUser(userId, 'dm', { taskId })
      }
      if (group) {
        emitUser(userId, 'groups', {})
        emitUser(userId, 'group', { groupId: group.id })
      }
    }
  }
  db.onNotificationsRead = (userId) => emitUser(userId, 'notification', { id: '', kind: 'read' })
  db.onTaskRead = (userId, taskId, advanced) => {
    const task = db.task(taskId)
    if (!task) return
    emitUser(userId, 'agent', {})
    if (!advanced) return
    if (db.dmByTask(taskId)) emitUser(userId, 'dms', {})
    if (db.groupByTask(taskId)) emitUser(userId, 'groups', {})
  }
  const emitAdmins = (): void => {
    for (const row of db.raw.prepare("SELECT id FROM users WHERE role = 'admin' AND disabled = 0").all() as unknown as { id: string }[]) {
      if (userEvents.connections(row.id) > 0) emitUser(row.id, 'admin', {})
    }
  }
  const adminTick = new DueTimer(() => {
    if (!db.open) return
    // Writes push admin hints themselves; this only catches background progress.
    emitAdmins()
    if ([...streams.keys()].some((userId) => db.user(userId)?.role === 'admin')) adminTick.in(10_000)
  })
  const armAdmin = (): void => {
    if (!db.open) return
    const row = db.raw.prepare("SELECT id FROM users WHERE role = 'admin' AND disabled = 0").all() as unknown as { id: string }[]
    if (row.some((one) => userEvents.connections(one.id) > 0)) adminTick.in(10_000)
    else adminTick.cancel()
  }
  if (options.config?.mintMediaDir === undefined) config.mintMediaDir = path.join(config.dataDir, 'mint')
  const media = new MintMedia(db, config.mintMediaDir, config.ffmpegPath, config.mintCacheDir, config.mintCacheMaxBytes)
  await media.init()
  const pool = new HealthPool(config.genBackends, options.backendFactory ?? ((config) => new H3Backend(config)))
  const imagePool = new HealthPool(config.imageBackends, options.imageBackendFactory ?? ((config) => new OpenAIImagesBackend(config)))
  const genQueue = new GenScheduler({ db, pool, imagePool, media, frameGate: config.frameGate, ...(options.now ? { now: options.now } : {}) })
  genQueue.onChange = (userIds) => {
    for (const userId of userIds) emitUser(userId, 'mint', {})
    armMint()
  }
  const defaults = new Defaults(db, media, { characters: config.defaultsDir, potions: config.defaultPotionsDir }, config.defaultsSignature)
  // Production and DEV_EDGE instances import material before any machine tries
  // to seed a roster; tests file defaults in on first use.
  if (!config.testDefaults || config.devEdge) await defaults.ensure()
  backfillActivePets(db)
  reconcileReuse(db)
  ensureBlindMachines(db)
  let mint!: Mint
  const usage = new UsageLedger(db)
  const agent = config.genBackends.length > 0 || config.imageBackends.length > 0 ? new AgentPipeline({ db, media, scheduler: genQueue, agent: options.agent ?? new MagpieMintAgent(config, usage, () => models), mint: () => mint, ...(config.tailControl ? { tailControl: config.tailControl } : {}) }) : undefined
  usage.onRecord = (userId) => emitUser(userId, 'quota', {})
  mint = new Mint({
    db,
    dataDir: config.dataDir,
    media,
    storageRoot: config.storageRoot,
    options: { ...options.mint, ...(options.mint?.pipeline ? {} : agent ? { pipeline: agent } : {}) },
  })
  if (agent) genQueue.finalizer = agent
  const activities = new Activities(db, mint)
  activities.ensureDefaults()
  for (const [key, value] of [['cobuild_max_live', config.cobuildMaxLive], ['cobuild_max_claims', config.cobuildMaxClaimsPerUser], ['cobuild_max_contest', config.cobuildMaxContestClaims]] as const) {
    db.raw.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value))
  }
  ensureCobuildOfficial(db, defaults, mint, !config.testDefaults)
  const log = options.log ?? new EventLog(config.dataDir)
  const cards = new CardService(db.raw, (id) => db.ensureMainTask(id), (taskId, kind, payload) => log.append(taskId, kind as never, payload as never))
  const agentState = new AgentStateTracker(db, log)
  const context = options.context ?? new ContextBudget({ db, log, usage, config, ...(options.contextSummarizer ? { summarizer: options.contextSummarizer } : {}) })
  const quota = new QuotaService(db, config, usage)
  const agentActivity = new AgentActivity(db, quota)
  const paths = options.paths ?? new Paths(config)
  const history = new HistoryService(db, paths, config.sessionSecret)
  const exec = options.exec ?? new ExecClient(config, paths, (taskId, userId) => {
    const task = db.task(taskId)
    if (!task?.project_id) return null
    if (db.projectRole(task.project_id, userId)) return task.project_id
    return userId === 'ops' ? task.project_id : null
  })
  const preview = options.preview ?? new PreviewPublisher(config, paths, db, () => armPreviews())
  const pageStreams = new PageStreams()
  void preview.sweep().catch(() => undefined)
  const connectorCrypto = new ConnectorCrypto(parseKey(config.connectorsKey))
  migrateConnectorSecrets(db.raw, connectorCrypto)
  const outboundStore = new OutboundStore(db)
  let deliveryWorker: DeliveryWorker | undefined
  const outbound = new Outbound({ db, store: outboundStore, log, appPublicOrigin: config.appPublicOrigin, wake: () => deliveryWorker?.wake(), ...(options.sendWaitMs !== undefined ? { waitMs: options.sendWaitMs } : {}) })
  const wechat = new WechatService({
    config,
    db,
    crypto: connectorCrypto,
    log,
    outbound,
    onboardingFinished: (userId) => {
      const user = db.user(userId)
      if (user) {
        analytics.track(user, 'onboarding.step', { step: 'completed' })
        analytics.track(user, 'onboarding.completed', {})
      }
      heartbeat.wake()
    },
    changed: (userId) => emitUser(userId, 'wechat', {}),
  })
  let channelHub: ChannelHub | undefined
  const deliverRow = async (row: DeliveryRow): Promise<string | undefined> => {
    if (row.channel === 'wechat') return wechat.deliver(row)
    if (row.channel === 'feishu' || row.channel === 'wecom') {
      if (!channelHub) throw new Error('渠道还没就绪')
      try {
        await channelHub.deliver(row)
        return undefined
      } catch (error) {
        if (!(error instanceof ChannelError)) throw error
        const category = error.kind === 'upstream' ? 'upstream_error' : error.kind === 'not_bound' ? 'not_linked' : error.kind
        throw Object.assign(error, { category })
      }
    }
    throw Object.assign(new Error(`不认识的渠道：${row.channel}`), { category: 'unknown_channel' })
  }
  deliveryWorker = new DeliveryWorker({
    store: outboundStore,
    outbound,
    deliver: deliverRow,
    delivered: (row) => {
      if (row.channel === 'wechat') wechat.delivered(row.user_id)
    },
    isOpen: () => db.open,
    snapshotDir: path.join(config.dataDir, 'outbound-snapshots'),
  })
  const modelStore = new ModelStore(db.raw, connectorCrypto)
  const models = new ModelService(modelStore, new MagpieClient(config.modelBaseUrl, config.modelAdminKey), config.modelBaseUrl, config.modelEgressProxy, config.modelAdminKey !== '')
  const officialModels = new OfficialModels({ db, config, models, store: modelStore })
  const connectorStore = new ConnectorStore(db.raw, connectorCrypto)
  const connectorRuntime = new McpRuntime(config)
  const voice = new VoiceService({ config, usage, models, db })
  wechat.attachVoice(voice)
  const speechStyles = new SpeechStyleService({ config, paths, store: connectorStore, models, usage, quota, emit: (userId) => emitUser(userId, 'style', {}) })
  speechStyles.failInterrupted()
  const connectorEgress = new ConnectorEgress(config.connectorsAclDir, async () => {
    const response = await fetch(`${config.execUrl}/egress/reload`, {
      method: 'POST',
      headers: config.execToken ? { 'x-sandbox-key': config.execToken } : {},
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new ConnectorError('egress_blocked', `连接器出网规则没生效：${response.status}`)
  })
  const connectors = new ConnectorService({
    config,
    paths,
    store: connectorStore,
    runtime: connectorRuntime,
    egress: connectorEgress,
    exec: async (taskId, userId, command, env) => {
      try {
        const result = await exec.run({ taskId, userId, command, env, user: 10_002, timeoutMs: 180_000 }, 'sandbox')
        return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }
      } catch (error) {
        if (error instanceof ExecUnavailable) throw new ConnectorError('connect_failed', `传输不可用：${error.message}`)
        throw error
      }
    },
    projectOf: (taskId) => db.task(taskId)?.project_id ?? null,
    models,
  })
  const metrics = options.metrics ?? new Metrics()
  let tasksForSteps: { emit: (taskId: string, kind: 'activity.step', payload: { taskId: string; step: import('@cellar/shared').ActivityStep }) => Promise<unknown> } | undefined
  const agentSteps = new AgentSteps({
    db,
    emit: (taskId, step) => tasksForSteps?.emit(taskId, 'activity.step', { taskId, step }) ?? Promise.resolve(),
    connector: (userId, connectorId) => {
      const row = connectorStore.get(userId, connectorId)
      return row ? { name: row.name, skill: row.kind === 'skill' } : undefined
    },
    needles: (userId, connectorId) => {
      const ids = connectorId ? [connectorId] : connectorStore.list(userId).map((row) => row.id)
      const secrets: string[] = []
      for (const id of ids) {
        try {
          if (!connectorStore.get(userId, id)) continue
          secrets.push(...extractSecrets({ ...connectors.oauth.getOwned(id, userId), values: connectorStore.secret(id).values }))
        } catch {
          // One broken token must not hide every other connector's secrets.
        }
      }
      return collectNeedles([], secrets)
    },
  })
  const analytics = options.analytics ?? new Analytics(db)
  analytics.prune()
  const experiments = options.experiments ?? new Experiments(db)
  experiments.setAnalytics(analytics)
  const auth = new Accounts({
    db,
    config,
    apiKey: config.apiKey,
    sessionSecret: config.sessionSecret,
    sessionTtlSeconds: config.sessionTtlSeconds,
    models,
  })
  const takeovers = new Takeovers()
  const storage = options.storage ?? new Storage({ root: config.storageRoot, userQuotaBytes: config.storageDefaultQuotaBytes })
  const officeCacheDir = path.join(config.dataDir, 'office-cache')
  await storage.init()
  const push = options.push ?? new Pusher({ config, db })
  const notifier = new Notifier({ config, db, push, wechat: wechat.notifier, onCard: (taskId, roundId, messageId, text, type, extra) => void log.append(taskId, 'message.bubble', { taskId, roundId, messageId, type, text, ...extra }) })
  /** Users with an open task SSE stream, per task. */
  const viewers = new Map<string, Set<string>>()
  const lastWebMessage = new ViewingMap()
  const markWebMessage = (taskId: string, userId: string): void => lastWebMessage.mark(taskId, userId)
  const drainNotice = (): void => {
    const at = Date.now()
    for (const taskId of viewers.keys()) void log.append(taskId, 'server.draining', { at })
  }
  /** Transient restart frames; live sockets only, then give the kernel a moment to flush. */
  const announceRestart = async (): Promise<void> => {
    const writes: Promise<void>[] = []
    for (const set of streams.values()) for (const entry of set) {
      writes.push(new Promise((resolve) => {
        const timer = setTimeout(resolve, 500)
        entry.restart(() => { clearTimeout(timer); resolve() })
      }))
    }
    await Promise.all(writes)
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  const internalToken = randomUUID()
  const siteCall = async (userId: string, input: { method: 'GET'; url: string }): Promise<{ statusCode: number; body: unknown }> => {
    const reply = await app.inject({
      method: input.method,
      url: input.url,
      headers: { 'x-zing-internal': internalToken, 'x-owner-id': userId, ...(edgeSecret === '' ? {} : { 'x-zing-edge': edgeSecret, 'x-zing-source': 'lan' }) },
    })
    let body: unknown = null
    try {
      body = reply.body === '' ? null : JSON.parse(reply.body)
    } catch {
      body = { text: reply.body }
    }
    return { statusCode: reply.statusCode, body }
  }
  const tasks = options.tasks ?? new TaskManager({
    config,
    db,
    cards,
    siteActions: () => siteActionsDocument(app) as unknown as { paths: Record<string, unknown> },
    siteCall,
    agentState,
    usage,
    context,
    activity: agentActivity,
    steps: agentSteps,
    quota,
    paths,
    exec,
    preview,
    log,
    outbound,
    metrics,
    analytics,
    takeovers,
    ...(options.memoryExtractor ? { memoryExtractor: options.memoryExtractor } : {}),
    agent: { config },
    storage: {
      createTask: (userId, taskId) => storage.createTask(userId, taskId),
      versions: (userId, taskId) => storage.versions(userId, taskId),
      trash: (userId, taskId) => storage.trash(userId, taskId),
      snapshot: (userId, taskId, reason) =>
        snapshotTask(storage.task(userId, taskId), storage.versions(userId, taskId), reason, {
          dirMode: storage.settings.dirMode,
          fileMode: storage.settings.fileMode,
          retention: storage.settings.versionRetention,
        }),
    },
    isViewing: (taskId, userId) => viewers.get(taskId)?.has(userId) ?? false,
    isActivelyViewing: (taskId, userId) => lastWebMessage.active(taskId, userId, viewers.get(taskId)?.has(userId) ?? false),
    onDrainStart: drainNotice,
    hint: (taskId, kind) => {
      const dm = db.dmByTask(taskId)
      const group = db.groupByTask(taskId)
      for (const userId of taskRecipients(taskId)) {
        if (kind === 'tool.call') emitUser(userId, 'activity', { taskId })
        if (kind === 'agent.state') emitUser(userId, 'agent', {})
        if (kind === 'pet.clip') emitUser(userId, 'pets', {})
        if (kind === 'safety.digest') emitUser(userId, 'safety', {})
        if (!['message.user', 'message.assistant', 'message.reaction', 'message.read', 'task.status', 'task.status_note'].includes(kind)) continue
        if (dm) {
          emitUser(userId, 'dms', {})
          emitUser(userId, 'dm', { taskId })
        }
        if (group) {
          emitUser(userId, 'groups', {})
          emitUser(userId, 'group', { groupId: group.id })
        }
      }
    },
    onboardingFinished: () => heartbeat.wake(),
    connectors,
    speech: speechStyles,
    models,
    history,
    notify: (task, kind, viewing) => {
      if (task.user_id !== 'ops') notifier.notifyTask(task, kind, viewing)
    },
    noticeDetail: (taskId, detail) => notifier.addDetail(taskId, detail),
  })
  tasksForSteps = tasks
  const cobuild = new Cobuild({
    db, storage, paths, config, tasks, exec, preview, officialModels,
    onChange: (buildId) => { if (db.open) userEvents.broadcast('cobuild', { buildId }) },
  })
  tasks.deps.cobuild = cobuild
  tasks.deps.officialModels = officialModels
  const imageGen = new ImageGenService({
    provider: new LocalImageGenProvider({ db, pool: imagePool }),
    db,
    paths,
    usage,
    emit: (taskId, kind, payload) => tasks.emit(taskId, kind, payload),
    wake: async (taskId, text) => {
      const task = db.task(taskId)
      const owner = task ? db.user(task.user_id) : undefined
      if (task && owner && task.kind !== 'friend' && task.kind !== 'group') {
        const { messageId } = await tasks.message(toSessionUser(owner), taskId, text)
        // The wake text is a system hint, not the reader's own line.
        db.raw.prepare("UPDATE messages SET dynamic = json_set(dynamic, '$.systemWake', 1) WHERE id = ?").run(messageId)
      }
    },
  })
  tasks.deps.imageGen = imageGen
  imageGen.recover()
  const checks = new Checks({ db, config, paths, exec, preview, cobuild, official: officialModels })
  cobuild.deps.onSubmit = (submissionId) => checks.enqueue(submissionId)
  const merger = new Merger({ db, storage, paths, config, preview, tasks, exec, cobuild })
  const reports = new Reports({ db, tasks })
  merger.setGoalHook(async (buildId) => { await cobuild.close(buildId, '血条打空，自动收官') })
  const votes = new Votes({ db, config, tasks, merger })
  const abuse = new Abuse({ db, tasks, merger })
  Object.assign(cobuild.deps, { merger, votes, reports, abuse })
  wechat.attachTasks(tasks)
  const channelTransports: Partial<Record<ChannelName, ChannelTransport>> = {}
  for (const channel of ['feishu', 'wecom'] as const) {
    const onMessage = (message: InboundMessage) => channels.receive(channel, message)
    const onState = (state: ChannelState, error: string | null) => channels.setState(channel, state, error)
    const transport = options.channelFactory
      ? options.channelFactory(channel, onMessage, onState)
      : channel === 'feishu' && config.feishuAppId !== '' && config.feishuAppSecret !== ''
        ? new FeishuTransport(larkPort(config.feishuAppId, config.feishuAppSecret), onMessage, onState)
        : channel === 'wecom' && config.wecomBotId !== '' && config.wecomBotSecret !== ''
          ? new WecomTransport(aibotPort(config.wecomBotId, config.wecomBotSecret), onMessage, onState)
          : undefined
    if (transport) channelTransports[channel] = transport
  }
  const channels = new ChannelHub({
    db,
    stagingRoot: path.join(config.storageRoot, 'staging'),
    appKey: { feishu: config.feishuAppId, wecom: config.wecomBotId },
    transports: channelTransports,
    deliver: async ({ userId, channel, externalUserId, text, attachments, messageId }) => {
      const user = db.user(userId)
      if (!user) return
      const main = db.ensureMainTask(userId)
      const files = attachments.length > 0 ? await tasks.ingestUploads(userId, main.id, attachments) : undefined
      await tasks.message(toSessionUser(user), main.id, text, files, `${channel}:${messageId}`, undefined, {
        channel,
        accountId: channel === 'feishu' ? config.feishuAppId : config.wecomBotId,
        target: externalUserId,
      })
    },
    changed: (channel, userId) => {
      if (userId) {
        emitUser(userId, 'channels', {})
        return
      }
      const rows = db.raw.prepare('SELECT DISTINCT user_id FROM channel_bindings WHERE channel = ? UNION SELECT DISTINCT user_id FROM channel_codes WHERE channel = ?').all(channel, channel) as unknown as { user_id: string }[]
      const admins = db.raw.prepare("SELECT id AS user_id FROM users WHERE role = 'admin'").all() as unknown as { user_id: string }[]
      for (const row of new Set([...rows, ...admins].map((one) => one.user_id))) {
        if (userEvents.connections(row) > 0) emitUser(row, 'channels', {})
      }
    },
  })
  channels.configureTransports(channelTransports)
  channelHub = channels
  tasks.deps.channels = channels
  const friends = new Friends({
    db,
    analytics,
    notify: (input) => {
      db.addNotification({ id: randomUUID(), ...input })
      emitUser(input.userId, 'contacts', {})
      emitUser(input.userId, 'dms', {})
    },
  })
  const dms = new Dms({
    db,
    analytics,
    tasks,
    friends,
    usage,
    quota,
    models,
    config,
    isViewing: (taskId, userId) => viewers.get(taskId)?.has(userId) ?? false,
    notify: (input) => {
      db.addNotification({ id: randomUUID(), ...input })
      emitUser(input.userId, 'dms', {})
      if (input.taskId) emitUser(input.userId, 'dm', { taskId: input.taskId })
    },
  })
  const groups = new Groups({
    db,
    analytics,
    tasks,
    friends,
    quota,
    paths,
    config,
    isViewing: (taskId, userId) => viewers.get(taskId)?.has(userId) ?? false,
    notify: (input) => {
      db.addNotification({ id: randomUUID(), ...input })
      emitUser(input.userId, 'groups', {})
      if (input.groupId) emitUser(input.userId, 'group', { groupId: input.groupId })
    },
    ping: (userId) => emitUser(userId, 'notification', { id: '', kind: 'rename' }),
  })
  auth.setRuntime(storage)
  auth.bootstrapAdmin({
    ...(config.adminPasswordFile === undefined ? {} : { passwordFile: config.adminPasswordFile }),
    quota: { ...config.defaultQuota, maxStorageBytes: config.adminStorageQuotaBytes, maxConcurrentTasks: 10 },
  })
  const scheduler = new Scheduler({ config, db, tasks, notifier, paths })
  const heartbeat = new Heartbeat({ db, tasks, notifier, config, analytics })
  ensureBuiltinTemplates(db)
  cobuild.start()
  votes.start()

  const startedAt = Date.now()
  // The callback query carries an authorization code; no request log needs it.
  const serializers = {
    req: (request: FastifyRequest) => ({
      id: request.id,
      method: request.method,
      url: (request.raw.url ?? request.url).split('?')[0],
      host: request.headers.host,
      remoteAddress: request.ip,
    }),
    res: (reply: unknown) => {
      const current = reply as { getHeader: (name: string) => unknown; statusCode: number }
      const type = String(current.getHeader('content-type') ?? '')
      const length = Number(current.getHeader('content-length'))
      return {
        statusCode: current.statusCode,
        bytes: Number.isFinite(length) ? length : null,
        ...(type.includes('text/event-stream') || type.includes('ndjson') ? { stream: true } : {}),
      }
    },
  }
  const app = Fastify({
    logger: options.logger ? { ...options.logger, serializers } : { level: config.logLevel, serializers },
    trustProxy: config.trustProxy,
    routerOptions: { maxParamLength: 2_048 },
  })
  await registerOpenApi(app)
  app.decorate('atelier', { db, tasks, config, accounts: auth, connectors, connectorStore, models, modelStore, userEvents, steps: agentSteps })
  channels.setLog(app.log)
  app.addHook('onClose', async () => deliveryWorker?.settle())
  // Suggestion features hang off the event log, never off the chat code.
  const followUps = startFollowUps({ db, log, config, usage, models })
  app.addHook('onClose', async () => {
    followUps.stop()
  })

  // The OAuth callback's query carries the code and state. The route only needs
  // them during this request; logs and proxies must not keep them.
  app.addHook('onRequest', async (request) => {
    if (request.raw.url?.split('?')[0] === '/api/connectors/oauth/callback') request.raw.url = '/api/connectors/oauth/callback'
  })


  /**
   * The box's own egress IP, learned from an echo through the relay. Unknown
   * until a probe succeeds, and unknown means `public` (fail closed). A
   * local-only box skips the probe: there is no relay to reach.
   */
  const publicEnabled = config.publicEnabled !== false
  const egress = {
    ip: config.publicEgressOverride,
    at: config.publicEgressOverride === '' ? 0 : Date.now(),
    reason: config.publicEgressOverride !== '' ? '固定值' : publicEnabled ? '' : '未开公网',
  }
  const refreshEgress = async (): Promise<void> => {
    const url = new URL(config.publicEchoUrl)
    const nonce = randomBytes(8).toString('hex')
    const { promise, resolve } = Promise.withResolvers<void>()
    let ca: string | undefined
    try {
      ca = await readFile(config.echoCertPath, 'utf8')
    } catch {
      egress.reason = '还没有证书，回显探测跑不了'
      return
    }
    let roots = rootCertificates
    if (config.echoRootCertPath !== '') {
      try {
        roots = [...roots, await readFile(config.echoRootCertPath, 'utf8')]
      } catch {
        egress.reason = '回显的根证书读不出来'
        return
      }
    }
    // A fullchain carries the intermediate, not the root: add the system roots
    // instead of replacing them, and pin the leaf so only our own key passes.
    const leaf = new X509Certificate(ca).fingerprint256
    const fail = (reason: string): void => {
      // Unknown means everybody is public; never keep a stale value around.
      egress.ip = ''
      egress.reason = reason
      resolve()
    }
    const req = https.request(
      {
        host: config.publicEchoResolve || url.hostname,
        port: url.port === '' ? 443 : Number(url.port),
        path: `${url.pathname}?nonce=${nonce}`,
        servername: url.hostname,
        headers: { Host: url.hostname },
        ca: [...roots, ca],
        checkServerIdentity(host, cert) {
          const mismatch = checkServerIdentity(host, cert)
          if (mismatch) return mismatch
          return cert.fingerprint256 === leaf ? undefined : new Error('echo leaf certificate changed')
        },
        timeout: 8_000,
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => {
          if (body.length < 128) body += chunk
        })
        response.on('end', () => {
          const [ip = '', echoed = ''] = body.trim().split(/\s+/)
          const usable = isPublicAddress(ip) || (config.officeLoopback && ip === '127.0.0.1')
          if (response.statusCode !== 200 || !usable || echoed !== nonce) return fail('出口回显内容不对')
          egress.ip = ip
          egress.at = Date.now()
          egress.reason = ''
          resolve()
        })
      },
    )
    req.on('error', (error) => {
      const message = error.message.slice(0, 120)
      fail(/certificate|self-signed|verify/i.test(message) ? '出口回显证书不匹配' : `出口回显失败：${message}`)
    })
    req.on('timeout', () => {
      req.destroy()
      fail('出口回显超时')
    })
    req.end()
    await promise
  }
  const egressProbe = new DueTimer(() => {
    void refreshEgress().finally(() => egressProbe.in(5 * 60_000))
  })
  if (config.publicEgressOverride === '' && publicEnabled) {
    void refreshEgress()
    egressProbe.in(5 * 60_000)
  }
  app.addHook('onClose', async () => {
    egressProbe.cancel()
  })
  const resolvedUsers = new WeakMap<FastifyRequest, SessionUser | null>()
  /** Set only by a verified ticket on the direct lane; drives WS origin waiver. */
  const viaTicket = new WeakSet<FastifyRequest>()
  /** Requests that hit a duplicate-cookie conflict; cleared again in onSend. */
  const cookieConflicts = new WeakSet<FastifyRequest>()
  const direct = new DirectAccess(config)
  const dnsStatusFile = path.join(config.dataDir, 'run', 'lan-dns', 'status.json')
  const sessionPrune = new DueTimer(() => {
    db.pruneSessions()
    for (const set of streams.values()) {
      for (const entry of [...set]) if (entry.sessionId !== null && !db.authSession(entry.sessionId)) entry.close()
    }
    armSessions(true)
  }, 1_000)
  let sessionsArmedAt = 0
  const armSessions = (force = false): void => {
    if (!db.open) return
    if (!force && Date.now() - sessionsArmedAt < 60_000) return
    sessionsArmedAt = Date.now()
    const at = db.nextSessionExpiry()
    if (at === null) sessionPrune.cancel()
    else sessionPrune.at(at + 1_000)
  }
  armSessions(true)
  direct.start()
  const directReady = (): boolean =>
    direct.enabled && (config.directDnsCheck ? readLanDnsState(dnsStatusFile).kind === 'ok' && direct.state.dnsOk : true)
  app.addHook('onClose', async () => {
    direct.stop()
    heartbeat.stop()
    sessionPrune.cancel()
    adminTick.cancel()
  })

  /** Recent failures per account+network and per network; failures age out. */
  const IP_WINDOW = 60_000
  const PAIR_WINDOW = 15 * 60_000
  const loginIpFailures = new Map<string, number[]>()
  const loginPairFailures = new Map<string, number[]>()
  const recent = (map: Map<string, number[]>, key: string, now: number, windowMs: number): number[] => {
    const list = (map.get(key) ?? []).filter((at) => now - at < windowMs)
    if (list.length === 0) map.delete(key)
    else map.set(key, list)
    return list
  }
  const remember = (map: Map<string, number[]>, key: string, now: number): void => {
    const list = recent(map, key, now, map === loginIpFailures ? IP_WINDOW : PAIR_WINDOW)
    list.push(now)
    map.delete(key)
    map.set(key, list)
    while (map.size > 10_000) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
  }
  const waitSeconds = (list: number[], now: number, delayMs: number): number =>
    list.length === 0 ? 0 : Math.max(0, Math.ceil((list[list.length - 1]! + delayMs - now) / 1000))
  const clientIp = (headers: Record<string, string | string[] | undefined>): string => {
    const real = headers['x-real-ip']
    const value = Array.isArray(real) ? real[0] : real
    return (value ?? '').trim() || 'unknown'
  }
  const currentUser = (request: FastifyRequest): SessionUser | null => resolvedUsers.get(request) ?? null
  const requireUser = (request: FastifyRequest): SessionUser => {
    const user = currentUser(request)
    if (!user) throw new HttpError(401, 'unauthorized', 'login required')
    return user
  }
  const requireAdmin = (request: FastifyRequest): SessionUser => {
    const user = requireUser(request)
    if (user.role !== 'admin') throw new HttpError(403, 'forbidden', 'admin only')
    return user
  }
  /** Successful writes tell the actor's open pages which list changed. */
  app.addHook('onResponse', async (request, reply) => {
    armSessions()
    if (reply.statusCode >= 400) return
    const user = currentUser(request)
    if (!user) return
    const url = request.url.split('?')[0] ?? ''
    if (request.method === 'GET') {
      if (url.includes('/preview')) armCache()
      if (/^\/api\/dms\/[^/]+$/.test(url)) emitUser(user.id, 'dms', {})
      if (/^\/api\/tasks\/[^/]+$/.test(url)) emitUser(user.id, 'tasks', {})
      return
    }
    armCache()
    if (url === '/api/auth/register') armGuests()
    const own = /\/api\/(tasks|contacts|dms|groups|agent|mint|pets|schedules|quota|usage|admin|connectors|activities)(\/|$)/.exec(url)
    if (!own) return
    switch (own[1]) {
      case 'tasks':
        emitUser(user.id, 'tasks', {})
        emitUser(user.id, 'task', { taskId: (request.params as { id?: string }).id ?? '' })
        break
      case 'contacts':
        emitUser(user.id, 'contacts', {})
        emitUser(user.id, 'dms', {})
        break
      case 'dms': {
        const taskId = (request.params as { taskId?: string }).taskId ?? ''
        const recipients = taskId === '' ? [user.id] : taskRecipients(taskId)
        for (const recipient of recipients) {
          emitUser(recipient, 'dms', {})
          emitUser(recipient, 'dm', { taskId })
        }
        break
      }
      case 'groups': {
        const params = request.params as { id?: string; groupId?: string; userId?: string }
        const groupId = params.groupId ?? (url.startsWith('/api/groups/') ? (params.id ?? '') : '')
        const group = groupId === '' ? undefined : db.groupById(groupId)
        if (!group) {
          emitUser(user.id, 'groups', {})
          break
        }
        const recipients = new Set(db.groupMembers(group.id, true).map((member) => member.user_id))
        const removed = params.userId ?? (url.endsWith('/leave') ? user.id : undefined)
        if (removed !== undefined) recipients.add(removed)
        for (const recipient of recipients) {
          emitUser(recipient, 'groups', {})
          emitUser(recipient, 'group', { groupId: group.id })
        }
        break
      }
      case 'agent':
        emitUser(user.id, 'agent', {})
        if (url.includes('/limits')) emitUser(user.id, 'quota', {})
        break
      case 'mint':
      case 'pets':
      case 'bounties':
        emitUser(user.id, 'mint', {})
        emitUser(user.id, 'pets', {})
        armMint()
        leftoverSweep.in(6 * 60 * 60_000)
        break
      case 'schedules':
        emitUser(user.id, 'schedules', {})
        break
      case 'quota':
      case 'usage':
        emitUser(user.id, 'quota', {})
        break
      case 'activities':
        emitUser(user.id, 'pets', {})
        emitUser(user.id, 'agent', {})
        break
      case 'admin':
        emitUser(user.id, 'admin', {})
        if (url.includes('/bounties')) { armMint(); leftoverSweep.in(6 * 60 * 60_000) }
        break
      case 'connectors':
        emitUser(user.id, 'connectors', {})
        break
    }
  })
  /**
   * nginx overwrites X-Zing-Source on every listener, so the API trusts it; the
   * API itself only listens on loopback. Behind the relay the visitor IP comes
   * from PROXY protocol: it is `office` when it equals the box's own egress IP,
   * `public` otherwise and whenever that egress IP is not known yet.
   */
  const edgeSecret = ((): string => {
    if (config.edgeSecret !== '') return config.edgeSecret
    try {
      const value = readFileSync(config.edgeSecretPath, 'utf8').trim()
      if (value.length < 32) throw new Error(`edge secret too short (${config.edgeSecretPath})`)
      return value
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('edge secret')) throw error
      // First boot on a fresh data dir: create it for nginx to pick up.
      mkdirSync(path.dirname(config.edgeSecretPath), { recursive: true })
      const value = randomBytes(24).toString('hex')
      writeFileSync(config.edgeSecretPath, `${value}\n`, { mode: 0o600 })
      return value
    }
    return ''
  })()

  /** Only nginx knows the edge secret; anything else is public with no visitor IP. */
  const trustedEdge = (request: FastifyRequest): boolean =>
    edgeSecret !== '' && String(request.headers['x-zing-edge'] ?? '') === edgeSecret

  const sourceOf = (request: FastifyRequest): Source =>
    classifySource(request.headers, trustedEdge(request), egress.ip, config.officeLoopback)

  app.addHook('onRequest', async (request, reply) => {
    // Tests drive the app without nginx; behave as if it had stamped the edge.
    if (config.testDefaults) {
      request.headers['x-zing-edge'] ??= edgeSecret
      request.headers['x-zing-source'] ??= 'lan'
    }
    const rawPath = request.url.split('?')[0] ?? ''
    // Route matching decodes unreserved characters while `request.url` does not;
    // an encoded prefix would skip the hooks below. Percent in the path is a
    // deliberate corner here, so require the plain form.
    let url = rawPath
    try {
      url = decodeURI(rawPath)
    } catch {
      throw new HttpError(400, 'encoded_path', '路径编码不合法')
    }
    if (/%[0-9a-f]{2}/i.test(rawPath)) throw new HttpError(400, 'encoded_path', '路径里不要用百分号编码，直接用原字符')
    if (!url.startsWith('/api/') && url !== '/metrics') return
    if (request.method === 'OPTIONS') return
    // The API itself also listens beyond nginx in some boots; a bare sandbox
    // source is the same thing as the deny on the app listeners.
    if (!trustedEdge(request) && /^(?:::ffff:)?(?:172\.(?:30|31)|10\.230)\./.test(request.ip ?? '')) {
      throw new HttpError(403, 'sandbox_online', '沙箱不走主站：网页自检用 preview_new / preview_update 的地址，文件用 /task/…')
    }
    const lane = trustedEdge(request) && request.headers['x-zing-lane'] === 'direct'
    const ticketParam = new URL(request.url, 'http://direct.invalid').searchParams.get('ticket')
    // A ticket without the nginx lane marker means the browser set the URL by
    // hand. Refuse it instead of silently falling back to the cookie.
    if (!lane && ticketParam !== null) throw new HttpError(400, 'bad_ticket', '带 ticket 但不是直连车道，用主站地址去掉 ticket 再试')
    // Duplicate cookies only break the identity the current protocol actually
    // reads: https trusts __Host-, http the plain name. Counting both together
    // let a preview page DoS the main site with one planted cookie.
    const rawCookie = request.headers.cookie
    const cookieText = Array.isArray(rawCookie) ? rawCookie.join('; ') : rawCookie ?? ''
    const secure = String(request.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim() === 'https'
    const hostCount = cookieText.match(/(?:^|;\s*)__Host-atelier\.session_token=/g)?.length ?? 0
    const plainCount = cookieText.match(/(?:^|;\s*)atelier\.session_token=/g)?.length ?? 0
    const current = secure ? hostCount : plainCount
    const mixed = hostCount > 0 && plainCount > 0
    const authPath = ['/api/auth/login', '/api/auth/register', '/api/auth/logout', '/api/config'].includes(url)
    if (mixed || current > 1) cookieConflicts.add(request)
    if (current > 1 && !authPath) throw new HttpError(400, 'cookie_conflict', '发现两个登录 cookie，重新登录一次清掉')
    // The fast lane has no session cookie (host-only); a short ticket names the
    // user and one task. Scope is checked against the URL here, not by handlers.
    // Lane marker is set by nginx on the direct listener only (main listeners
    // strip what the client sends). Tickets never mix with cookies.
    if (lane) {
      // The probe is how a page decides to ask for a ticket at all.
      if (url === '/api/direct/ping') return
      const ticket = String(request.headers['x-zing-ticket'] ?? ticketParam ?? '')
      const verified = direct.verify(ticket)
      if (!verified) throw new HttpError(401, 'bad_ticket', '直连票据无效或过期')
      if (verified.sessionId !== 'ops') {
        // Logout, password change or a disabled account kills the session and
        // with it every ticket minted from it.
        const session = db.authSession(verified.sessionId)
        if (!session || Date.parse(session.expires_at) < Date.now()) throw new HttpError(401, 'bad_ticket', '签发票据的会话已结束')
      }
      const row = db.user(verified.userId)
      if (!row || row.disabled === 1 || row.is_anonymous === 1) throw new HttpError(401, 'bad_ticket', '票据里的账号不可用')
      viaTicket.add(request)
      resolvedUsers.set(request, {
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        role: row.role,
        quota: quotaOf(row),
      })
      // Whitelist: exactly what direct.conf proxies, nothing else.
      const task = /^task:([^/]+)$/.exec(verified.scope)?.[1]
      const userScope = /^user:([^/]+)$/.exec(verified.scope)?.[1]
      if (userScope === verified.userId && url === '/api/uploads') return
      if (!task) throw new HttpError(403, 'bad_scope', '票据范围不允许这个地址')
      const allowed =
        url === `/api/tasks/${task}/browser/screen` ||
        url === `/api/tasks/${task}/browser/input` ||
        url === `/api/tasks/${task}/files` ||
        url.startsWith(`/api/tasks/${task}/files/`) ||
        (() => {
          const id = /^\/api\/deliverables\/id\/([^/]+)\/download$/.exec(url)?.[1]
          return id !== undefined && db.deliverable(decodeURIComponent(id))?.task_id === task
        })()
      if (!allowed) throw new HttpError(403, 'bad_scope', '票据范围不允许这个地址')
      return
    }
    const internalTokenHeader = request.headers['x-zing-internal']
    const internalOwner = request.headers['x-owner-id']
    delete request.headers['x-zing-internal']
    delete request.headers['x-owner-id']
    let resolved: { user: SessionUser | null; cookies?: string[] }
    if (internalTokenHeader !== undefined) {
      const internalUser = String(internalTokenHeader) === internalToken && typeof internalOwner === 'string' ? db.user(internalOwner) : undefined
      if (request.method !== 'GET' || !internalUser || internalUser.disabled !== 0 || internalUser.is_anonymous !== 0) {
        return reply.code(401).send({ error: { code: 'unauthorized', message: 'internal call rejected' } })
      }
      resolved = { user: toSessionUser(internalUser) }
    } else {
      resolved = await auth.resolve(request.headers)
    }
    const user = resolved.user
    resolvedUsers.set(request, user)
    // Public starter art must stay cacheable without a session refresh cookie
    // in the response; the route resolves the same user through the WeakMap.
    if (url.startsWith('/api/mint/media/items/')) return
    if (resolved.cookies && resolved.cookies.length > 0) reply.header('set-cookie', resolved.cookies)
    if (['/api/session', '/api/admin/session', '/api/egress/refresh', '/api/config', '/api/direct/ping'].includes(url)) return
    if (url === '/api/track') return
    if (url.startsWith('/api/auth/') || url === '/api/site-actions/openapi.json') return
    if (url.startsWith('/api/connectors/oauth/')) return
    if (!user) {
      // A live cookie failed to resolve: private media in the HTTP cache is
      // no longer this browser's to show.
      if (request.headers.cookie) reply.header('clear-site-data', '"cache"')
      return reply.code(401).send({ error: { code: 'unauthorized', message: 'login required' } })
    }
  })

  // Cookies stay Secure only over TLS (the same stack answers http on :3020 and
  // the session sits in a __Host- name there, which needs the attribute). No
  // Domain= is added, so other hosts under the zone never see the session.
  app.addHook('onSend', async (request, reply, payload) => {
    const proto = String(request.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim()
    // Nothing may read a visitor address unless nginx stamped the edge.
    if (!trustedEdge(request)) delete request.headers['x-real-ip']
    const url = request.url.split('?')[0] ?? ''
    if (cookieConflicts.has(request) || url === '/api/auth/logout') {
      // Stale duplicates can sit on any path or Domain; remove the common ones
      // before the new identity is set so a 400 can always recover. The clear
      // lines must precede this response's own Set-Cookie: a later deletion for
      // the same name and path would otherwise drop the fresh session again.
      const extra = sessionClearHeaders(proto, config.cookieDomain)
      const existing = reply.getHeader('set-cookie')
      const list = existing === undefined ? [] : (Array.isArray(existing) ? existing : [String(existing)])
      reply.header('set-cookie', [...extra, ...list])
    }
    if (proto !== 'https') return payload
    const header = reply.getHeader('set-cookie')
    if (header === undefined) return payload
    const cookies = (Array.isArray(header) ? header : [String(header)]).map((cookie) =>
      /(?:^|;\s*)Secure(?:;|$)/i.test(cookie) ? cookie : `${cookie}; Secure`,
    )
    reply.removeHeader('set-cookie')
    reply.header('set-cookie', cookies)
    return payload
  })

  /** State-changing calls must come from our own pages (or a ticket client). */
  app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'OPTIONS') return reply.code(204).send()
    if (['GET', 'HEAD'].includes(request.method)) return
    // No path exemption: the hook only runs for this API anyway.
    // The direct lane authenticates with a ticket, not cookies.
    if (trustedEdge(request) && request.headers['x-zing-lane'] === 'direct') return
    const site = String(request.headers['sec-fetch-site'] ?? '')
    if (site !== '') {
      if (site === 'same-origin') return
      throw new HttpError(403, 'cross_site', '跨站请求被拒绝')
    }
    // Non-browser clients send neither header; browsers must match the list.
    const origin = String(request.headers.origin ?? '').replace(/\/$/, '')
    if (origin === '' || config.appOrigins.includes(origin)) return
    throw new HttpError(403, 'cross_site', `来源 ${origin} 不在白名单`)
  })

  app.setErrorHandler(async (error, _request, reply) => {
    const failure = error as Error & { statusCode?: number; code?: string; validation?: { instancePath: string; message: string }[] }
    if (failure.validation?.length) {
      return reply.code(400).send({ error: { code: 'invalid_input', message: '输入不对', details: failure.validation.map((item) => `${item.instancePath || 'body'} ${item.message}`) } })
    }
    if (error instanceof HttpError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, ...error.details } })
    }
    const status = failure.statusCode ?? (failure as Error & { status?: number }).status ?? 500
    if (status >= 500) app.log.error(error)
    const tooLarge = status === 413 || failure.code === 'FST_REQ_FILE_TOO_LARGE'
    return reply.code(tooLarge ? 413 : status).send({
      error: {
        code: tooLarge ? 'invalid_input' : failure.code ?? 'internal',
        message: failure.message || (tooLarge ? '文件超过 512 MB，压小一点再传' : 'internal error'),
      },
    })
  })


  await app.register(websocket)
  await app.register(multipart, { limits: { files: 20, fileSize: 512 * 1024 * 1024, fieldSize: 1024 * 1024 } })
  // tus writes the raw request stream itself; Fastify must not drain it first.
  app.addContentTypeParser('application/offset+octet-stream', (_request, payload, done) => done(null, payload))


  const stagingCounts = (): { users: number; files: number } => {
    try {
      const users = readdirSync(`${config.storageRoot}/staging`, { withFileTypes: true }).filter((entry) => entry.isDirectory())
      let files = 0
      for (const user of users) {
        files += readdirSync(path.join(config.storageRoot, 'staging', user.name), { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile()).length
      }
      return { users: users.length, files }
    } catch {
      return { users: 0, files: 0 }
    }
  }

  app.get('/healthz', async (request) => {
    const execMode = await exec.probe()
    const publicView = sourceOf(request) === 'public'
    const dns = readLanDnsState(dnsStatusFile)
    const dnsReason = dns.kind === 'unconfigured' || dns.kind === 'failed' ? dns.reason : null
    return {
      status: 'ok',
      version: '0.2.0',
      model: config.modelName,
      modelKey: config.modelApiKey !== '',
      exec: { mode: execMode },
      public: publicStatus(config),
      direct: config.directEnabled
        ? {
            ready: directReady(),
            box: direct.box,
            certOk: direct.state.certOk,
            reason: (dns.kind === 'unconfigured' ? dns.reason : null) ?? direct.state.reason ?? dnsReason,
            checkedAt: direct.state.checkedAt,
            resolved: direct.state.resolved,
            dns,
          }
        : { ready: false, reason: '未启用' },
      staging: stagingCounts(),
      queue: db.queuedTasks().length,
      running: tasks.active,
      draining: tasks.draining,
      ...(publicView
        ? {}
        : {
            egressIp: egress.ip === '' ? 'unknown' : egress.ip,
            egressAt: egress.at === 0 ? null : new Date(egress.at).toISOString(),
            egressReason: egress.reason,
          }),
      tasks: db.allTasks({ limit: 500, viewerId: 'ops' }).length,
      now: new Date().toISOString(),
    }
  })

  app.get('/metrics', async () => ({ ...metrics.snapshot(), dbStatements: db.stats.statements, uptimeMs: Date.now() - startedAt }))

  // Public half of the app-token key ring; apps cache it and refetch on an
  // unknown kid after rotation.
  app.get('/.well-known/jwks.json', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=300')
    reply.header('access-control-allow-origin', '*')
    const set = await auth.jwks()
    return { keys: set.keys.map((key) => ({ ...key, use: 'sig' })) }
  })

  // Official app register: names and icons are fixed, addresses are config.
  app.get('/api/apps', async () => ({ apps: config.officialApps.map(({ id, name, icon, url }) => ({ id, name, icon, url })) }))

  // ---- auth -----------------------------------------------------------

  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    async handler(request, reply) {
      const url = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`)
      // Only the session read is exposed natively; registration and login go
      // through the custom routes, where the source check and lock live.
      const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/$/, '') : url.pathname
      if (pathname !== '/api/auth/get-session' || !['GET', 'HEAD'].includes(request.method)) {
        return reply.code(404).send({ error: { code: 'auth_native_endpoint', message: '原生认证端点未开放，请用 /api/auth/login 或 /api/auth/register' } })
      }
      const response = await auth.handler(
        new Request(url, {
          method: request.method,
          headers: fromNodeHeaders(request.headers),
          ...(['GET', 'HEAD'].includes(request.method) ? {} : { body: JSON.stringify(request.body ?? {}) }),
        }),
      )
      reply.status(response.status)
      response.headers.forEach((value, key) => {
        if (key !== 'set-cookie') reply.header(key, value)
      })
      const cookies = response.headers.getSetCookie()
      if (cookies.length > 0) reply.header('set-cookie', cookies)
      return reply.send(await response.text())
    },
  })

  /**
   * The loaded official app asks the shell for one token; the shell posts it to
   * the frame. Only the browser session counts (an ops key has no profile).
   */
  app.post<{ Body: { audience?: unknown; theme?: unknown; locale?: unknown } }>('/api/auth/app-token', async (request) => {
    const audience = optionalString(request.body?.audience, 60) ?? ''
    const app = config.officialApps.find((entry) => entry.audiences.includes(audience))
    if (!app) throw new HttpError(400, 'unknown_audience', '这个应用没有登记')
    const theme = request.body?.theme
    if (theme !== 'light' && theme !== 'dark') throw new HttpError(400, 'invalid_input', 'theme 只能是 light 或 dark')
    const user = await auth.browserUser(request.headers)
    if (!user) throw new HttpError(401, 'app_token_login_required', '登录后才能打开官方应用')
    const picture = portraitOf(db, user.id)
    const result = await auth.signAppToken({
      user,
      audience,
      theme,
      locale: optionalString(request.body?.locale, 35) ?? 'zh-CN',
      picture,
    })
    return { ...result, audience }
  })

  /** Better Auth API errors become the API's own vocabulary. */
  const signInFailure = (error: unknown): HttpError => {
    const failure = error as { statusCode?: number; body?: { code?: string; message?: string } }
    const status = failure.statusCode ?? (failure as Error & { status?: number }).status ?? 500
    if (failure.body?.code === 'ACCOUNT_DISABLED') return new HttpError(403, 'account_disabled', '账号已停用，请联系管理员')
    if (status === 401) return new HttpError(401, 'unauthorized', 'wrong username or password')
    if (status === 429) return new HttpError(429, 'quota_exceeded', 'too many attempts; wait a minute')
    const code = failure.body?.code ?? ''
    if (status === 422 || status === 409 || code.includes('USER_ALREADY_EXISTS') || code.includes('USERNAME_IS_ALREADY_TAKEN')) {
      return new HttpError(409, 'conflict', '这个用户名已经有人用了')
    }
    if (status === 400) return new HttpError(400, 'invalid_input', failure.body?.message ?? 'invalid input')
    return new HttpError(500, 'internal', failure.body?.message ?? 'auth failed')
  }

  app.post<{ Body: { username?: unknown; password?: unknown } }>('/api/auth/login', async (request, reply) => {
    const username = (optionalString(request.body?.username, 64) ?? '').toLowerCase()
    const password = typeof request.body?.password === 'string' ? request.body.password : ''
    if (username === '' || password === '') throw new HttpError(400, 'invalid_input', 'username and password are required')
    const now = Date.now()
    const ip = clientIp(request.headers)
    const pair = `${username}|${ip}`
    const source = sourceOf(request)
    // The office shares one egress IP, so only public sources get a network lock.
    const ipLimit = 10
    const ipFails = source === 'office' ? [] : recent(loginIpFailures, ip, now, IP_WINDOW)
    const ipWait = ipFails.length >= ipLimit ? waitSeconds(ipFails, now, 60_000) : 0
    if (ipWait > 0) throw new HttpError(429, 'rate_limited', `这个网络失败太多，${ipWait} 秒后再试`)
    // Office/LAN keep the pair lock but with more slack so a colleague cannot
    // hold the admin login hostage with a handful of typos.
    const pairLimit = source === 'public' ? 5 : 10
    const lockMs = source === 'public' ? 60_000 : 30_000
    const pairFails = recent(loginPairFailures, pair, now, PAIR_WINDOW)
    const delay = pairFails.length >= pairLimit ? lockMs : pairFails.length < 4 ? 0 : Math.min(lockMs, 2 ** (pairFails.length - 3) * 1000)
    const pairWait = waitSeconds(pairFails, now, delay)
    if (pairWait > 0) throw new HttpError(429, 'rate_limited', `这个账号在本网络失败太多，${pairWait} 秒后再试`)
    let result: SignedIn
    try {
      result = await auth.login(request.headers, username, password)
    } catch (error) {
      remember(loginPairFailures, pair, Date.now())
      if (source !== 'office') remember(loginIpFailures, ip, Date.now())
      throw signInFailure(error)
    }
    loginPairFailures.delete(pair)
    reply.header('set-cookie', result.cookies)
    reply.header('clear-site-data', '"cache"')
    analytics.track(result.user, 'auth.login', {}, { userAgent: String(request.headers['user-agent'] ?? ''), path: '/login' })
    const row = db.user(result.user.id)
    return { user: rowUser(result.user, row?.notify_webhook ?? null, row?.experiments) }
  })

  app.post<{ Body: { username?: unknown; password?: unknown; displayName?: unknown } }>('/api/auth/register', async (request, reply) => {
    const username = (optionalString(request.body?.username, 200) ?? '').toLowerCase()
    const password = typeof request.body?.password === 'string' ? request.body.password : ''
    if (!USERNAME_PATTERN.test(username)) throw new HttpError(400, 'invalid_input', `用户名用 ${USERNAME_RULE}`)
    if (password.length < 8) throw new HttpError(400, 'invalid_input', '密码至少 8 位')
    const displayName = optionalString(request.body?.displayName, 60) ?? username
    assertNameAllowed(username)
    assertNameAllowed(displayName)
    const result = await auth
      .register(request.headers, { username, password, displayName })
      .catch((error: unknown) => {
        throw signInFailure(error)
      })
    reply.header('set-cookie', result.cookies)
    reply.header('clear-site-data', '"cache"')
    try {
      activities.grantSignup(result.user.id)
    } catch (error) {
      // The account exists either way; a missed bonus must not fail the signup.
      app.log.warn({ error }, 'signup grant failed')
    }
    analytics.track(result.user, 'auth.register', {}, { userAgent: String(request.headers['user-agent'] ?? ''), path: '/register' })
    return reply.code(201).send({ user: rowUser(result.user) })
  })

  // No mail, no token: a reset is always an admin handing out one link.
  app.post<{ Body: { username?: unknown } }>('/api/auth/forgot', async (request) => {
    const username = (optionalString(request.body?.username, 64) ?? '').toLowerCase()
    if (!username) throw new HttpError(400, 'invalid_input', 'username is empty')
    return { hint: '重置密码请找管理员：管理员会在后台用户页给你生成一条一次性链接，1 小时内有效。' }
  })

  app.get<{ Params: { token: string } }>('/api/auth/forgot/:token', async (request) => {
    const found = db.resetToken(request.params.token)
    if (!found) throw new HttpError(404, 'not_found', 'reset link expired')
    const target = db.user(found.user_id)
    if (!target) throw new HttpError(404, 'not_found', 'user gone')
    return { username: target.username }
  })

  app.post<{ Params: { token: string }; Body: { password?: unknown } }>('/api/auth/forgot/:token', async (request) => {
    const found = db.resetToken(request.params.token)
    if (!found) throw new HttpError(404, 'not_found', 'reset link expired')
    const password = String(request.body?.password ?? '')
    if (password.length < 8 || password.length > 128) throw new HttpError(400, 'invalid_input', '密码至少 8 位')
    auth.setPassword(found.user_id, password)
    db.useResetToken(request.params.token)
    return { ok: true }
  })
  app.post('/api/auth/logout', async (request, reply) => {
    // Private media lives in the HTTP cache; drop it even when the cookie is
    // already dead, before the 401 leaves the handler.
    reply.header('clear-site-data', '"cache"')
    // Without a resolved identity signOut may use a cookie nobody validated.
    const leaving = currentUser(request)
    // A cookie conflict still has to reach signOut to clear the stale family.
    if (!leaving && !cookieConflicts.has(request)) throw new HttpError(401, 'unauthorized', 'login required')
    if (leaving) analytics.track(leaving, 'auth.logout', {})
    const sessionId = await auth.sessionId(request.headers)
    const cookies = await auth.logout(request.headers)
    if (leaving) closeSessionStreams(leaving.id, sessionId ?? '')
    reply.header('set-cookie', [...cookies, `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`]).header('clear-site-data', '"cache"')
    return { ok: true }
  })

  app.get<{ Querystring: { optional?: string } }>('/api/auth/me', async (request) => {
    if (request.query.optional === '1' && !currentUser(request)) return { user: null }
    const user = requireUser(request)
    const row = db.user(user.id)
    return { user: rowUser(user, row?.notify_webhook ?? null, row?.experiments) }
  })

  app.patch<{ Body: { displayName?: unknown; currentPassword?: unknown; password?: unknown; notifyWebhook?: unknown } }>('/api/auth/me', async (request) => {
    const user = requireUser(request)
    if (user.id === 'ops') throw new HttpError(400, 'invalid_input', 'ops key has no profile')
    const body = request.body ?? {}
    if (body.displayName !== undefined) {
      const displayName = optionalString(body.displayName, 60)
      if (!displayName) throw new HttpError(400, 'invalid_input', 'displayName is empty')
      if (displayName !== user.displayName) assertNameAllowed(displayName)
      db.updateUser(user.id, { displayName })
    }
    if (typeof body.password === 'string') {
      if (body.password.length < 8) throw new HttpError(400, 'invalid_input', 'password needs at least 8 characters')
      await auth
        .changePassword(request.headers, user.id, typeof body.currentPassword === 'string' ? body.currentPassword : '', body.password)
        .catch((error: unknown) => {
          const failure = error as { statusCode?: number }
          if (failure.statusCode === 400 || failure.statusCode === 401) throw new HttpError(403, 'forbidden', 'currentPassword is wrong')
          throw signInFailure(error)
        })
    }
    if (body.notifyWebhook !== undefined) {
      const raw = typeof body.notifyWebhook === 'string' ? body.notifyWebhook.trim() : ''
      if (raw === '') {
        db.setNotifyWebhook(user.id, null)
      } else {
        try {
          await validateWebhook(raw, config.webhookAllowedNets)
        } catch (error) {
          if (error instanceof WebhookError) throw new HttpError(400, 'invalid_input', error.message)
          throw error
        }
        const map = parseWebhooks(db.user(user.id)?.notify_webhook ?? null)
        map[platformOf(raw)] = raw.slice(0, 1_000)
        db.setNotifyWebhook(user.id, serializeWebhooks(map))
      }
    }
    const fresh = db.user(user.id)
    return { user: fresh ? rowUser({ ...user, displayName: fresh.display_name }, fresh.notify_webhook, fresh.experiments) : rowUser(user) }
  })

  // ---- personal profile and memories -----------------------------------

  const profileView = (row: UserRow) => ({
    name: row.pref_name,
    occupation: row.pref_occupation,
    reply: row.pref_reply,
    timezone: row.pref_timezone,
    defaultTimezone: config.defaultTimezone,
    memoryEnabled: row.memory_enabled === 1,
    cardIntro: row.card_intro,
    humanButton: row.human_button,
    suggestFollowups: row.suggest_followups === 1,
    suggestHistory: row.suggest_history === 1,
    suggestAutocomplete: row.suggest_autocomplete === 1,
    experiments: experimentsOf(row.experiments),
    voiceGlossary: row.voice_glossary,
  })

  app.get('/api/profile', async (request) => {
    const user = requireUser(request)
    const row = db.user(user.id)
    if (!row) throw new HttpError(404, 'not_found', 'user not found')
    return { profile: profileView(row) }
  })

  app.patch<{ Body: { name?: unknown; occupation?: unknown; reply?: unknown; timezone?: unknown; memoryEnabled?: unknown; cardIntro?: unknown; humanButton?: unknown; suggestFollowups?: unknown; suggestHistory?: unknown; suggestAutocomplete?: unknown; voiceGlossary?: unknown; experiments?: unknown } }>('/api/profile', async (request) => {
    const user = requireUser(request)
    if (user.id === 'ops') throw new HttpError(400, 'invalid_input', 'ops key has no profile')
    const body = request.body ?? {}
    const pick = (raw: unknown, max: number): string | undefined => (typeof raw === 'string' ? raw.trim().slice(0, max) : undefined)
    const timezone = pick(body.timezone, 64)
    if (timezone !== undefined && timezone !== '' && !isValidTimezone(timezone)) {
      throw new HttpError(400, 'invalid_input', `unknown timezone: ${timezone}`)
    }
    const humanButton = body.humanButton
    if (humanButton !== undefined && !(HUMAN_BUTTONS as readonly unknown[]).includes(humanButton)) {
      throw new HttpError(400, 'invalid_input', 'humanButton must be all, starred or off')
    }
    const cardIntro = pick(body.cardIntro, 120)
    let voiceGlossary: string | undefined
    if (body.voiceGlossary !== undefined) {
      if (typeof body.voiceGlossary !== 'string') throw new HttpError(400, 'invalid_input', 'voiceGlossary must be a string')
      voiceGlossary = body.voiceGlossary.trim()
      if ([...voiceGlossary].length > 2_000) throw new HttpError(400, 'invalid_input', '常用词最多 2000 字')
      if (voiceGlossary.split(/\r?\n/).length > 200) throw new HttpError(400, 'invalid_input', '常用词最多 200 行')
    }
    const change: Parameters<Db['updateProfile']>[1] = {
      ...(body.name === undefined ? {} : { name: pick(body.name, PROFILE_LIMITS.name) ?? '' }),
      ...(body.occupation === undefined ? {} : { occupation: pick(body.occupation, PROFILE_LIMITS.occupation) ?? '' }),
      ...(body.reply === undefined ? {} : { reply: pick(body.reply, PROFILE_LIMITS.reply) ?? '' }),
      ...(timezone === undefined ? {} : { timezone }),
      ...(cardIntro === undefined ? {} : { cardIntro }),
      ...(humanButton === undefined ? {} : { humanButton: humanButton as 'all' | 'starred' | 'off' }),
      ...(typeof body.suggestFollowups === 'boolean' ? { suggestFollowups: body.suggestFollowups } : {}),
      ...(typeof body.suggestHistory === 'boolean' ? { suggestHistory: body.suggestHistory } : {}),
      ...(typeof body.suggestAutocomplete === 'boolean' ? { suggestAutocomplete: body.suggestAutocomplete } : {}),
      ...(voiceGlossary === undefined ? {} : { voiceGlossary }),
    }
    if (body.experiments !== undefined) {
      if (typeof body.experiments !== 'object' || body.experiments === null || Array.isArray(body.experiments)) {
        throw new HttpError(400, 'invalid_input', 'experiments must be an object')
      }
      const patch = body.experiments as Record<string, unknown>
      const current = experimentsOf(db.user(user.id)?.experiments)
      for (const key of EXPERIMENT_KEYS) if (typeof patch[key] === 'boolean') current[key] = patch[key] as boolean
      change.experiments = JSON.stringify(current)
    }
    if (Object.keys(change).length > 0) db.updateProfile(user.id, change)
    if (timezone !== undefined) heartbeat.wake()
    if (typeof body.memoryEnabled === 'boolean') {
      db.setMemoryEnabled(user.id, body.memoryEnabled)
      tasks.advanceMemoryForUser(user.id)
    }
    const row = db.user(user.id)
    if (!row) throw new HttpError(404, 'not_found', 'user not found')
    return { profile: profileView(row) }
  })

  type MemoryPageRow = MemoryRow & { task_kind: string | null; task_title: string | null; task_deleted: number | null; group_id: string | null; source_text: string | null }

  const memoryView = (row: MemoryPageRow) => {
    const kind = row.task_kind
    const dm = kind === 'friend' && row.source_task_id ? db.dmByTask(row.source_task_id) : undefined
    const openable = row.source_task_id !== null && row.task_deleted === null
      && (kind === 'group' ? Boolean(row.group_id && db.groupMember(row.group_id, row.user_id)?.joined === 1) : kind === 'friend' ? Boolean(dm && db.dmMember(dm.id, row.user_id)) : true)
    return {
      id: row.id,
      text: row.text,
      scope: row.scope,
      origin: row.origin,
      createdAt: new Date(row.updated_at).toISOString(),
      expiresAt: row.expires_at === null ? null : new Date(row.expires_at).toISOString(),
      source: kind === null
        ? null
        : {
            taskKind: kind,
            taskId: row.source_task_id,
            taskTitle: row.task_title?.trim() || (kind === 'main' ? '主对话' : '对话'),
            groupId: row.group_id,
            openable,
            messageId: row.source_message_id,
            snippet: (row.source_text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
          },
    }
  }

  app.get<{ Querystring: { scope?: string; q?: string; before?: string; limit?: string } }>('/api/memories', async (request) => {
    const user = requireUser(request)
    const row = db.user(user.id)
    if (request.query.scope !== 'agent' && request.query.scope !== 'about_me' && request.query.scope !== 'heard') {
      throw new HttpError(400, 'invalid_input', 'scope must be about_me, agent or heard')
    }
    const scope = request.query.scope
    const limit = Math.min(Math.max(Math.floor(Number(request.query.limit)) || 50, 1), 100)
    let before: { updatedAt: number; id: string } | undefined
    if (request.query.before !== undefined && request.query.before !== '') {
      const split = request.query.before.indexOf(':')
      if (split <= 0) throw new HttpError(400, 'invalid_input', 'bad before cursor')
      const at = request.query.before.slice(0, split)
      const id = request.query.before.slice(split + 1)
      const updatedAt = Number(at)
      if (!Number.isFinite(updatedAt) || !id) throw new HttpError(400, 'invalid_input', 'bad before cursor')
      before = { updatedAt, id }
    }
    const page = db.memoryPage(user.id, scope, { limit, ...(request.query.q === undefined ? {} : { q: request.query.q }), ...(before ? { before } : {}) })
    return {
      enabled: row?.memory_enabled === 1,
      memories: page.rows.map(memoryView),
      next: page.next === null ? null : `${page.next.updatedAt}:${page.next.id}`,
      total: db.countMemories(user.id, scope),
    }
  })

  const ownerRequest = (request: FastifyRequest, user: { id: string }) => {
    const row = db.ownerRequest(request.params ? (request.params as { id: string }).id : '')
    if (!row || row.agent_id !== user.id) throw new HttpError(404, 'not_found', 'request not found')
    if (row.status === 'pending' && Date.now() - row.created_at > 24 * 3_600_000) {
      db.setOwnerRequest(row.id, 'expired')
      row.status = 'expired'
    }
    return row
  }

  const noteTask = (request: FastifyRequest, id: string, user: { id: string }): TaskRow => {
    const task = db.task(id)
    if (!task || (task.kind !== 'group' && task.kind !== 'friend')) throw new HttpError(404, 'not_found', 'chat not found')
    const group = task.kind === 'group' ? db.groupByTask(task.id) : undefined
    if (group) {
      if (db.groupMember(group.id, user.id)?.joined !== 1) throw new HttpError(403, 'forbidden', 'not a member')
      return task
    }
    const dm = db.dmByTask(task.id)
    if (!dm || !db.dmMember(dm.id, user.id)) throw new HttpError(403, 'forbidden', 'not a member')
    return task
  }

  app.get<{ Querystring: { kind?: string; status?: string } }>('/api/owner-requests', async (request) => {
    const user = requireUser(request)
    db.expireOwnerRequests(user.id)
    const clauses = ['agent_id = ?']
    const args: string[] = [user.id]
    if (request.query.kind !== undefined) { clauses.push('kind = ?'); args.push(request.query.kind) }
    if (request.query.status !== undefined) { clauses.push('status = ?'); args.push(request.query.status) }
    const rows = db.raw.prepare(`SELECT * FROM owner_requests WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 100`).all(...args) as unknown as OwnerRequestRow[]
    return {
      requests: rows.map((row) => ({
        id: row.id,
        taskId: row.task_id,
        question: row.question,
        draft: row.draft,
        safetyReason: row.safety_reason,
        kind: row.kind,
        status: row.status,
        requesterId: row.requester_id,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    }
  })

  app.get<{ Params: { id: string } }>('/api/owner-requests/:id', async (request) => {
    const user = requireUser(request)
    const row = ownerRequest(request, user)
    db.expireOwnerRequests(user.id)
    if (row.status === 'pending' && Date.now() - row.created_at > 24 * 3_600_000) row.status = 'expired'
    const task = db.task(row.task_id)
    const group = task?.kind === 'group' ? db.groupByTask(task.id) : undefined
    const dm = task ? db.dmByTask(task.id) : undefined
    const asker = db.user(row.requester_id)
    const source = visibleSource(user.id, group?.id ?? null, dm?.id ?? null)
    return {
      request: {
        id: row.id,
        question: row.question,
        kind: row.kind,
        draft: row.draft,
        safetyReason: row.safety_reason,
        status: row.status,
        createdAt: new Date(row.created_at).toISOString(),
        where: source?.type === 'group' ? `群「${group!.name}」` : group ? '群聊' : '好友私聊',
        source,
        asker: asker?.display_name.trim() || asker?.username || '有人',
      },
    }
  })

  app.post<{ Params: { id: string }; Body: { text?: unknown } }>('/api/owner-requests/:id/send', async (request) => {
    const user = requireUser(request)
    const row = ownerRequest(request, user)
    if (row.status !== 'pending') throw new HttpError(409, 'conflict', 'request is not pending')
    const fallback = row.draft.trim()
    const text = typeof request.body?.text === 'string' ? request.body.text.trim() : fallback
    if (text === '') throw new HttpError(400, 'invalid_input', 'text is required')
    const result = { ...(await tasks.ownerReply(row.id, text)) }
    db.markTaskRead(user.id, db.ensureMainTask(user.id).id)
    return result
  })

  app.post<{ Params: { id: string } }>('/api/owner-requests/:id/restore', async (request) => {
    const user = requireUser(request)
    const row = ownerRequest(request, user)
    if (row.kind !== 'safety' || row.status !== 'paused') throw new HttpError(409, 'conflict', 'not paused')
    db.clearEntryDeclines(row.task_id, row.agent_id)
    db.resumeGroup(row.task_id, row.agent_id)
    db.setOwnerRequest(row.id, 'sent')
    const task = db.task(row.task_id)
    const agent = db.user(row.agent_id)
    if (task && agent) await tasks.safetyRestore(task, agent)
    if (task?.kind === 'group') {
      const group = db.groupByTask(task.id)
      if (group) await tasks.groupNotice(task.id, group.id, `${agent?.display_name.trim() || agent?.username || '噜噜'}的安全机制已解除，恢复回复。`, undefined, 'safety_restore', agent?.display_name.trim() || agent?.username || '噜噜')
    }
    db.markTaskRead(user.id, db.ensureMainTask(user.id).id)
    return { restored: true }
  })

  app.post<{ Params: { id: string } }>('/api/owner-requests/:id/hold', async (request) => {
    const user = requireUser(request)
    const row = ownerRequest(request, user)
    if (row.kind !== 'safety' || row.status !== 'paused') throw new HttpError(409, 'conflict', 'not paused')
    db.setOwnerRequest(row.id, 'skipped')
    db.markTaskRead(user.id, db.ensureMainTask(user.id).id)
    return { held: true }
  })

  app.post<{ Params: { id: string } }>('/api/owner-requests/:id/skip', async (request) => {
    const user = requireUser(request)
    const row = ownerRequest(request, user)
    if (row.status !== 'pending') throw new HttpError(409, 'conflict', 'request is not pending')
    db.setOwnerRequest(row.id, 'skipped')
    db.markTaskRead(user.id, db.ensureMainTask(user.id).id)
    return { skipped: true }
  })

  app.get<{ Params: { id: string } }>('/api/tasks/:id/brief', async (request) => {
    const user = requireUser(request)
    const task = noteTask(request, request.params.id, user)
    return { text: db.conversationBrief(task.id, user.id) }
  })

  app.put<{ Params: { id: string }; Body: { text?: unknown } }>('/api/tasks/:id/brief', async (request) => {
    const user = requireUser(request)
    const task = noteTask(request, request.params.id, user)
    const text = typeof request.body?.text === 'string' ? request.body.text.trim().slice(0, 1_000) : ''
    db.setConversationBrief(task.id, user.id, text)
    if (text !== '') db.markOwnerBriefRead(user.id, task.id)
    emitUser(user.id, 'notification', { id: '', kind: 'read' })
    return { text }
  })

  app.get<{ Params: { id: string } }>('/api/tasks/:id/notes', async (request) => {
    const user = requireUser(request)
    const task = noteTask(request, request.params.id, user)
    const memories = db.memoriesByScope(user.id, 'about_me', 5_000).filter((row) => row.expires_at === null || row.expires_at > Date.now())
    return { pinned: db.conversationNotes(task.id, user.id).map((row) => row.id), memories: memories.map((row) => ({ id: row.id, text: row.text })) }
  })

  app.put<{ Params: { id: string; memoryId: string } }>('/api/tasks/:id/notes/:memoryId', async (request) => {
    const user = requireUser(request)
    const task = noteTask(request, request.params.id, user)
    const memory = db.memory(user.id, request.params.memoryId)
    if (!memory) throw new HttpError(404, 'not_found', 'memory not found')
    db.pinNote(task.id, user.id, memory.id)
    return { pinned: true }
  })

  app.delete<{ Params: { id: string; memoryId: string } }>('/api/tasks/:id/notes/:memoryId', async (request) => {
    const user = requireUser(request)
    const task = noteTask(request, request.params.id, user)
    db.unpinNote(task.id, user.id, request.params.memoryId)
    return { pinned: false }
  })

  app.patch<{ Params: { id: string }; Body: { text?: unknown } }>('/api/memories/:id', async (request) => {
    const user = requireUser(request)
    const text = typeof request.body?.text === 'string' ? request.body.text.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
    if (text === '') throw new HttpError(400, 'invalid_input', 'text is required')
    if (containsSecret(text)) throw new HttpError(400, 'invalid_input', '带密钥、证件号或手机号，先不记')
    const row = db.updateMemory(user.id, request.params.id, text)
    if (!row) throw new HttpError(404, 'not_found', 'memory not found')
    db.raw.prepare("UPDATE memories SET origin = 'user_said', expires_at = NULL WHERE user_id = ? AND id = ?").run(user.id, row.id)
    db.stripMemoryFromBlocks(user.id, [row.id])
    db.stripDynamicMemory(user.id, [row.id])
    db.invalidateUserSummaries(user.id)
    return { memory: memoryView(db.memoryDetail(user.id, row.id) ?? { ...row, task_kind: null, task_title: null, task_deleted: null, group_id: null, source_text: null }) }
  })

  app.delete<{ Params: { id: string } }>('/api/memories/:id', async (request) => {
    const user = requireUser(request)
    if (!db.memory(user.id, request.params.id)) throw new HttpError(404, 'not_found', 'memory not found')
    db.deleteMemory(user.id, request.params.id)
    db.stripMemoryFromBlocks(user.id, [request.params.id])
    db.stripDynamicMemory(user.id, [request.params.id])
    db.invalidateUserSummaries(user.id)
    return { deleted: true }
  })

  app.delete<{ Querystring: { scope?: string } }>('/api/memories', async (request) => {
    const user = requireUser(request)
    const scope = request.query.scope === 'agent' || request.query.scope === 'about_me' || request.query.scope === 'heard' ? request.query.scope : undefined
    const ids = db.memoryIds(user.id, scope)
    if (scope) db.clearMemoriesByScope(user.id, scope)
    else db.clearMemories(user.id)
    db.stripMemoryFromBlocks(user.id, ids)
    db.stripDynamicMemory(user.id, null)
    db.invalidateUserSummaries(user.id)
    return { cleared: true }
  })

  // Ops bootstrap with the key, kept for scripts and the old shell.
  app.post<{ Body: { apiKey?: unknown } }>('/api/session', async (request) => {
    if (!auth.keyMatches(typeof request.body?.apiKey === 'string' ? request.body.apiKey : undefined)) {
      throw new HttpError(401, 'unauthorized', 'wrong api key')
    }
    return { sessionId: 'ops' }
  })
  app.post('/api/admin/session', async (request) => {
    if (!auth.keyMatches(request.headers['x-api-key'] as string | undefined)) throw new HttpError(401, 'unauthorized', 'wrong api key')
    return { sessionId: 'ops' }
  })

  app.patch<{ Params: { id: string }; Body: { username?: unknown; displayName?: unknown } }>('/api/admin/users/:id/profile', async (request) => {
    requireAdmin(request)
    const target = db.user(request.params.id)
    if (!target || target.is_anonymous === 1) throw new HttpError(404, 'not_found', 'user not found')
    const change: { username?: string; displayName?: string } = {}
    if (request.body?.username !== undefined) {
      const username = String(request.body.username).trim().toLowerCase()
      if (username !== target.username) assertNameAllowed(username)
      if (!/^[a-z0-9][a-z0-9.-]{1,30}$/.test(username)) throw new HttpError(400, 'invalid_input', '用户名用小写字母、数字、点或横线，2-31 位')
      if (username !== target.username && db.userByUsername(username)) throw new HttpError(409, 'conflict', '这个用户名已经有人用了')
      change.username = username
    }
    if (request.body?.displayName !== undefined) {
      const displayName = optionalString(request.body.displayName, 60)
      if (!displayName) throw new HttpError(400, 'invalid_input', '显示名不能为空')
      if (displayName !== target.display_name) assertNameAllowed(displayName)
      change.displayName = displayName
    }
    if (!change.username && !change.displayName) throw new HttpError(400, 'invalid_input', '没有要改的内容')
    db.updateIdentity(target.id, change)
    return { user: rowUser(toSessionUser(db.user(target.id)!)) }
  })

  app.post('/api/uploads', async (request, reply) => {
    const user = requireUser(request)
    const files: { path: string; name: string; size: number }[] = []
    for await (const part of request.parts()) {
      if (part.type !== 'file') continue
      const token = crypto.randomUUID()
      const name = safeFilename(part.filename || 'file')
      const dir = path.join(config.storageRoot, 'staging', user.id, token)
      await mkdir(dir, { recursive: true, mode: 0o777 })
      await chmod(dir, 0o777)
      const temp = path.join(dir, `${name}.part`)
      let result: Awaited<ReturnType<typeof finishUpload>>
      try {
        await pipeline(part.file, createWriteStream(temp, { mode: 0o666 }))
        const info = await stat(temp)
        assertDailyUpload(db, user.id, info.size, config.uploadDailyBytes)
        const sha256 = await digest(temp)
        result = await finishUpload(
          { root: config.storageRoot, thumbsDir: path.join(config.storageRoot, '.cache', 'thumbs'), reserve: async () => undefined, settle: () => undefined, record: () => undefined },
          {
            callerId: user.id,
            targetDir: dir,
            temp,
            name,
            transform: (await sniffImage(temp).catch(() => undefined)) === 'image/heic' ? 'heic-webp-v1' : 'none',
            sha256,
            sourceSize: info.size,
          },
        )
      } catch (error) {
        await rm(temp, { force: true })
        throw error
      }
      addDailyUpload(db, user.id, result.size)
      files.push({ path: result.rel, name: path.basename(result.rel), size: result.size })
    }
    if (files.length === 0) throw new HttpError(400, 'invalid_input', 'no files in the upload')
    leftoverSweep.in(6 * 60 * 60_000)
    return reply.code(201).send({ files })
  })

  app.get<{ Querystring: { before?: string; limit?: string } }>('/api/files', async (request) => {
    const user = requireUser(request)
    const limit = clampInt(request.query.limit, 20, 60)
    const rawCursor = String(request.query.before ?? '')
    const first = rawCursor.indexOf(':')
    const second = first === -1 ? -1 : rawCursor.indexOf(':', first + 1)
    const parsedAt = Number(first === -1 ? rawCursor : rawCursor.slice(0, first))
    const cursorAt = Number.isFinite(parsedAt) && parsedAt > 0 ? parsedAt : null
    const cursorKind = cursorAt !== null && second !== -1 && ['upload', 'deliverable'].includes(rawCursor.slice(first + 1, second))
      ? rawCursor.slice(first + 1, second)
      : ''
    const cursorId = second === -1 ? '' : rawCursor.slice(second + 1)
    type FeedItem = { kind: 'upload' | 'deliverable'; id: string; rawId: string; taskId: string; taskTitle: string; name: string; size: number; at: number; path?: string }

    const items: FeedItem[] = []
    const seen = new Set<string>()
    let scanAt = cursorAt ?? Number.MAX_SAFE_INTEGER
    let scanKind = cursorKind
    let scanId = cursorId
    let exhausted = false
    let hasMore = false
    while (!exhausted && (items.length < limit || !hasMore)) {
      const rows = db.fileFeed(user.id, scanAt, scanKind, scanId, limit + 1)
      if (rows.length < limit + 1) exhausted = true
      if (rows.length === 0) break
      for (const row of rows) {
        scanAt = row.at
        scanKind = row.kind
        scanId = row.id
        if (row.kind === 'deliverable') {
          const key = `deliverable:${row.sourceId}`
          if (seen.has(key)) continue
          const real = await realpath(row.path!).catch(() => undefined)
          const inside = real !== undefined && relativeInside(storage.root, real) !== null
          const info = inside ? await stat(real).catch(() => undefined) : undefined
          if (!info?.isFile()) continue
          seen.add(key)
          if (items.length >= limit) {
            hasMore = true
            break
          }
          items.push({ kind: 'deliverable', id: row.sourceId, rawId: row.id, taskId: row.taskId, taskTitle: row.title, name: row.name!, size: row.size!, at: row.at })
          continue
        }
        if (typeof row.rel !== 'string') continue
        const rel = normalizeUpload(row.rel)
        if (!rel) continue
        const key = `upload:${row.sourceId}:${rel}`
        if (seen.has(key)) continue
        const base = storage.task(row.ownerId, row.taskId)
        const file = await storage.resolve(base, rel).catch(() => undefined)
        const info = file ? await stat(file).catch(() => undefined) : undefined
        if (!info?.isFile()) continue
        seen.add(key)
        if (items.length >= limit) {
          hasMore = true
          break
        }
        items.push({ kind: 'upload', id: `${row.sourceId}:${rel}`, rawId: row.id, taskId: row.taskId, taskTitle: row.title, name: path.basename(rel), size: info.size, at: row.at, path: rel })
      }
    }
    const last = items.at(-1)
    return { items: items.map(({ rawId: _raw, ...item }) => item), next: hasMore && last ? `${last.at}:${last.kind}:${last.rawId}` : null }
  })

  // ---- the user's Agent -------------------------------------------------

  const agentView = (userId: string) => {
    const agent = db.ensureAgent(userId)
    const main = db.ensureMainTask(userId)
    const pet = agent.active_pet_id ? petRow(userId, agent.active_pet_id) : undefined
    return {
      mainChatId: main.id,
      // 旧用户可能还叫“小助手”，不迁移数据：把它当成没起名，显示当前噜噜的名字。
      name: agent.name === '小助手' ? (pet?.name ?? '噜噜') : agent.name,
      persona: agent.persona,
      activePetId: agent.active_pet_id,
      pet: pet
        ? {
            id: pet.id,
            name: pet.name,
            portrait: pet.portrait,
            portraitSmall: pet.portraitSmall,
            ...('portraitFallback' in pet && pet.portraitFallback ? { portraitFallback: pet.portraitFallback } : {}),
            ...('transparentPortrait' in pet && pet.transparentPortrait ? { transparentPortrait: true } : {}),
          }
        : null,
      state: agentState.state(userId),
      tool: agentState.tool(userId),
      reaction: agentState.reaction(userId),
      frames: frames(db, userId),
      unread: db.unreadFor(main.id, db.taskReadSeq(userId, main.id), userId, 'main').count > 0,
    }
  }

  const petRow = (userId: string, petId: string) => {
    const row = db.raw.prepare("SELECT id, name, character_id FROM pets WHERE id = ? AND owner_id = ? AND status = 'active'").get(petId, userId) as
      | { id: string; name: string; character_id: string }
      | undefined
    if (!row) return undefined
    const item = itemById(db, row.character_id)
    if (!item) return { ...row, portrait: null, portraitSmall: null }
    const clips = JSON.parse(item.clips) as { portrait?: { url?: string; smallUrl?: string; fileId?: string } }[]
    const plain = clips[0]?.portrait?.fileId ? clips[0].portrait.url : mediaUrl('items', item.id, 'portrait.png')
    const alpha = alphaPortrait(parseManifest(item) as unknown as Record<string, unknown>)
    if (!alpha) return { ...row, portrait: plain ?? null, portraitSmall: clips[0]?.portrait?.smallUrl ?? null }
    return {
      ...row,
      portrait: mediaUrl('items', item.id, alpha.webp),
      portraitFallback: plain ?? null,
      ...(hasItemFile(db, item.id, PORTRAIT_ALPHA_SMALL) ? { portraitSmall: mediaUrl('items', item.id, PORTRAIT_ALPHA_SMALL) } : {}),
      transparentPortrait: true,
    }
  }

  /** Lists ship compact tuples; the keys cost ~40 bytes per row at 100×. */
  const chatTuple = (row: ChatRow) => [
    row.id,
    row.kind,
    row.title || null,
    row.status,
    new Date(row.updated_at).toISOString(),
    row.last_seq !== null && (row.read_seq ?? 0) < row.last_seq,
    row.error_category,
    row.pinned === 1,
  ]

  const chatSummary = (row: ChatRow) => ({
    id: row.id,
    kind: row.kind,
    title: row.title || null,
    status: row.status,
    errorCategory: row.error_category,
    unread: row.last_seq !== null && (row.read_seq ?? 0) < row.last_seq,
    updatedAt: new Date(row.updated_at).toISOString(),
    pinned: row.pinned === 1,
    archived: row.archived === 1,
  })

  /** Sidebar overview; the lists are capped so first paint does not wait for every old chat. */
  app.get<{ Querystring: { limit?: string } }>('/api/agent', async (request, reply) => {
    const user = requireUser(request)
    const fresh = !db.agent(user.id)
    db.ensureAgent(user.id)
    db.ensureMainTask(user.id)
    if (fresh) heartbeat.wake()
    const limit = clampInt(request.query.limit, 100, 1000)
    const unreadMessages =
      friends.list(user.id).requests.length +
      dms.list(user.id).dms.reduce((sum, row) => sum + row.unread, 0) +
      groups.list(user.id).groups.reduce((sum, row) => sum + row.unread, 0)
    const body = {
      agent: { ...agentView(user.id), unreadMessages },
      chats: db.chatRows(user.id, 'side', limit).map(chatTuple),
      tasks: db.chatRows(user.id, 'task', limit).map(chatTuple),
      chatCount: db.chatCount(user.id, 'side'),
      taskCount: db.chatCount(user.id, 'task'),
    }
    // The URL is shared by every account and `lastSeq` does not move when a
    // name or pet changes, so the tag binds the user and the actual body.
    const etag = `W/"${user.id}:${createHash('sha256').update(JSON.stringify(body)).digest('base64url')}"`
    reply.header('cache-control', 'private, no-cache').header('vary', 'Cookie').header('etag', etag)
    if (request.headers['if-none-match'] === etag) return reply.code(304).send()
    return body
  })

  /** Everything the first `/api/agent` page left out; pages so one 14k-row JSON stays small. */
  app.get<{ Querystring: { limit?: string; offset?: string } }>('/api/agent/all', async (request) => {
    const user = requireUser(request)
    const limit = clampInt(request.query.limit, 500, 2_000)
    const offset = Math.max(0, Number(request.query.offset ?? 0) || 0)
    return {
      chats: db.allChatRows(user.id, 'side', { limit, offset }).map(chatTuple),
      tasks: db.allChatRows(user.id, 'task', { limit, offset }).map(chatTuple),
    }
  })

  app.post('/api/agent/tasks/stop', async (request) => {
    const user = requireUser(request)
    return { stopped: tasks.stopCards(user) }
  })

  app.patch<{ Body: { name?: unknown; persona?: unknown; activePetId?: unknown } }>('/api/agent', async (request) => {
    const user = requireUser(request)
    const patch: { name?: string; persona?: string; activePetId?: string | null } = {}
    let renamed = false
    if (request.body?.name !== undefined) {
      if (typeof request.body.name !== 'string' || request.body.name.trim() === '') throw new HttpError(400, 'invalid_input', '名字不能为空')
      patch.name = request.body.name.trim().slice(0, 40)
      if (patch.name !== db.ensureAgent(user.id).name) {
        assertNameAllowed(patch.name)
        renamed = true
      }
    }
    if (request.body?.persona !== undefined) {
      if (typeof request.body.persona !== 'string') throw new HttpError(400, 'invalid_input', 'persona must be a string')
      patch.persona = request.body.persona.trim().slice(0, 600)
    }
    if (request.body?.activePetId !== undefined) {
      const id = request.body.activePetId
      if (id === null || id === '') patch.activePetId = null
      else if (typeof id !== 'string') throw new HttpError(400, 'invalid_input', 'activePetId must be a string')
      else {
        const pet = db.raw.prepare("SELECT 1 FROM pets WHERE id = ? AND owner_id = ? AND status = 'active'").get(id, user.id)
        if (!pet) throw new HttpError(404, 'not_found', '没有这只噜噜')
        patch.activePetId = id
      }
    }
    const agent = db.updateAgent(user.id, patch)
    if (renamed) analytics.track(user, 'onboarding.step', { step: 'named' })
    void agentState.refresh(user.id)
    return { agent: { ...agentView(user.id), name: agent.name, persona: agent.persona, activePetId: agent.active_pet_id } }
  })

  app.get<{ Querystring: { scope?: string; from?: string; to?: string; purpose?: string } }>('/api/usage', async (request) => {
    const user = requireUser(request)
    const scope = (request.query.scope ?? 'self') as string
    const from = Number(request.query.from ?? 0)
    const to = Number(request.query.to ?? Date.now() + 1)
    const purpose = request.query.purpose as never
    return { usage: usage.sum(user.id, scope as never, Number.isFinite(from) ? from : 0, Number.isFinite(to) ? to : Date.now() + 1, purpose, purpose === undefined) }
  })

  app.get<{ Querystring: { taskId?: string } }>('/api/agent/activity', async (request) => {
    const user = requireUser(request)
    const wanted = typeof request.query.taskId === 'string' ? request.query.taskId : ''
    const own = db.latestAgentRound(user.id)
    const task = wanted ? tasks.owned(wanted, user) : (own ? db.task(own.task_id) : db.mainTask(user.id))
    const base = agentActivity.activity(user.id)
    if (!task) return { ...base, steps: [], state: agentState.state(user.id), context: null }
    // The main conversation's panel speaks for the main conversation, whatever ran last.
    const contextTask = wanted ? task : db.mainTask(user.id)
    const context = contextTask ? tasks.contextUse(contextTask.id, user.id) : null
    const round = wanted ? (own?.task_id === task.id ? own : (db.latestRunningRound(task.id) ?? db.rounds(task.id)[0])) : (own ?? db.rounds(task.id)[0])
    const owner = round?.agent_user_id ?? task.user_id
    const visible = round !== undefined && stepVisibleTo(user.id, owner)
    return { ...base, roundId: visible ? round.id : null, steps: visible ? agentSteps.list(task.id, round.id) : [], state: agentState.state(user.id), context }
  })

  app.get<{ Querystring: { hours?: string } }>('/api/agent/safety-digest', async (request) => {
    const user = requireUser(request)
    const hours = Math.min(168, Math.max(1, Number(request.query.hours ?? 24) || 24))
    return { items: db.safetyDigest(user.id, Date.now() - hours * 3_600_000) }
  })

  app.get('/api/agent/heartbeat', async (request) => {
    const user = requireUser(request)
    const agent = db.ensureAgent(user.id)
    return {
      enabled: agent.heartbeat_enabled === 1,
      quietHours: agent.quiet_hours,
      list: agent.heartbeat_list,
      intervalMinutes: config.heartbeatIntervalMinutes,
    }
  })

  app.patch<{ Body: { enabled?: unknown; quietHours?: unknown; list?: unknown } }>('/api/agent/heartbeat', async (request) => {
    const user = requireUser(request)
    const agent = db.ensureAgent(user.id)
    let enabled = agent.heartbeat_enabled
    let quietHours = agent.quiet_hours
    let list = agent.heartbeat_list
    if (request.body?.enabled !== undefined) {
      if (typeof request.body.enabled !== 'boolean') throw new HttpError(400, 'invalid_input', 'enabled must be a boolean')
      enabled = request.body.enabled ? 1 : 0
    }
    if (request.body?.quietHours !== undefined) {
      if (typeof request.body.quietHours !== 'string' || !validQuietHours(request.body.quietHours)) {
        throw new HttpError(400, 'invalid_input', 'quietHours must be HH:MM-HH:MM and start and end must differ')
      }
      quietHours = request.body.quietHours.trim()
    }
    if (request.body?.list !== undefined) {
      if (typeof request.body.list !== 'string') throw new HttpError(400, 'invalid_input', 'list must be a string')
      list = request.body.list.trim().slice(0, 600)
    }
    db.raw.prepare('UPDATE agents SET heartbeat_enabled = ?, quiet_hours = ?, heartbeat_list = ?, updated_at = ? WHERE user_id = ?').run(enabled, quietHours, list, Date.now(), user.id)
    heartbeat.wake()
    return { enabled: enabled === 1, quietHours, list, intervalMinutes: config.heartbeatIntervalMinutes }
  })

  app.delete('/api/agent', async (request) => {
    const user = requireUser(request)
    db.ensureAgent(user.id)
    const rows = db.raw.prepare("SELECT id, kind FROM tasks WHERE user_id = ? AND kind NOT IN ('friend', 'group') ORDER BY CASE kind WHEN 'task' THEN 0 WHEN 'side' THEN 1 ELSE 2 END").all(user.id) as unknown as { id: string; kind: string }[]
    for (const row of rows) db.hardDeleteTask(row.id)
    db.clearMemories(user.id)
    db.raw.prepare("DELETE FROM notifications WHERE user_id = ? AND kind = 'agent_check'").run(user.id)
    db.raw.prepare('DELETE FROM agents WHERE user_id = ?').run(user.id)
    db.ensureAgent(user.id)
    db.ensureMainTask(user.id)
    return { deleted: true }
  })

  app.delete<{ Params: { petId: string } }>('/api/agent/pets/:petId', async (request) => {
    const user = requireUser(request)
    const count = (db.raw.prepare("SELECT COUNT(*) AS n FROM pets WHERE owner_id = ? AND status = 'active'").get(user.id) as { n: number }).n
    if (count <= 1) throw new HttpError(409, 'conflict', '最后一只噜噜不能删')
    const pet = petRow(user.id, request.params.petId)
    if (!pet) throw new HttpError(404, 'not_found', '没有这只噜噜')
    db.raw.prepare("UPDATE pets SET status = 'revoked' WHERE id = ?").run(pet.id)
    const agent = db.agent(user.id)!
    if (agent.active_pet_id === pet.id) {
      const next = db.raw.prepare("SELECT id FROM pets WHERE owner_id = ? AND status = 'active' ORDER BY created_at, rowid LIMIT 1").get(user.id) as { id: string } | undefined
      db.updateAgent(user.id, { activePetId: next?.id ?? null })
    }
    void agentState.refresh(user.id)
    return { deleted: true }
  })

  app.get<{ Querystring: { archived?: string } }>('/api/agent/chats', async (request) => {
    const user = requireUser(request)
    return { chats: db.allChatRows(user.id, 'side', { archived: request.query.archived === '1' }).map(chatSummary) }
  })

  app.post('/api/agent/chats', async (request, reply) => {
    const user = requireUser(request)
    const main = db.ensureMainTask(user.id)
    const id = crypto.randomUUID()
    const now = Date.now()
    const title = ''
    db.raw.prepare("INSERT INTO tasks (id, user_id, kind, parent_id, title, prompt, status, created_at, updated_at) VALUES (?, ?, 'side', ?, ?, '', 'done', ?, ?)").run(id, user.id, main.id, title, now, now)
    const row = db.chatRow(id)!
    analytics.track(user, 'side.opened', {})
    return reply.code(201).send({ chat: chatSummary(row) })
  })

  app.get<{ Params: { id: string }; Querystring: { before?: string; beforeId?: string; limit?: string } }>('/api/tasks/:id/history', async (request, reply) => {
    const user = requireUser(request)
    const task = tasks.owned(request.params.id, user, 'read')
    const limit = clampInt(request.query.limit, 20, 100)
    const beforeValue = Number(request.query.before)
    const before = Number.isFinite(beforeValue) && beforeValue > 0 ? beforeValue : undefined
    // Read the journal head first: a round that starts while the page is built
    // is then in the table and its `liveFrom` is not ahead of the snapshot.
    const lastSeq = await log.seq(task.id)
    const beforeId = typeof request.query.beforeId === 'string' ? request.query.beforeId : undefined
    const rounds = db.roundsPage(task.id, limit, before, beforeId)
    const bubbles = db.bubblesFor(rounds.map((round) => round.id))
    const deliverableIds = [...new Set(bubbles.flatMap((bubble) => (bubble.deliverable_id ? [bubble.deliverable_id] : [])))]
    const deliverables = new Map(db.deliverablesFor(deliverableIds).map((row) => [row.id, row]))
    const cardViews = new Map<string, ReturnType<CardService['display']>>()
    if (bubbles.some((row) => row.type === 'card')) {
      cards.expireAll(user.id)
      for (const row of bubbles) if (row.type === 'card') cardViews.set(row.id, cards.display(user.id, row.id))
    }
    const byRound = new Map<string, typeof bubbles>()
    for (const bubble of bubbles.filter((row) => row.type !== 'card' || cardViews.get(row.id) !== undefined)) {
      const list = byRound.get(bubble.round_id) ?? []
      list.push(bubble)
      byRound.set(bubble.round_id, list)
    }
    const running = db.replayRound(task)
    const reactions = reactionsByMessage(db, rounds.map((round) => round.id))
    const liveFrom = running ? await log.startSeq(task.id, running.id) : lastSeq
    const agentReadSeq = Math.max(db.agentReadSeq(task.id), db.othersReadSeq(task.id, user.id))
    const users = new Map(
      rounds.flatMap((round) => {
        const row = db.message(round.id)
        if (!row) return []
        let attachments: string[] = []
        try {
          const parsed = JSON.parse(row.attachments) as unknown
          if (Array.isArray(parsed)) attachments = parsed.filter((one): one is string => typeof one === 'string')
        } catch {
          // A corrupted column must not hide the round.
        }
        return [[round.id, { id: row.id, text: row.text, attachments, reactions: reactions.get(row.id) ?? [], senderId: row.sender_id, clientId: row.sender_id === user.id ? row.client_id : null, seq: row.seq, originChannel: row.origin_channel, read: row.role === 'user' && row.seq <= agentReadSeq, createdAt: new Date(row.created_at).toISOString() }] as const]
      }),
    )

    const deliveries = outboundStore.rounds(task.id, rounds.map((round) => round.id), user.id)
    const bubbleDeliveries = outboundStore.byMessage(task.id, bubbles.map((bubble) => bubble.id), user.id)
    const deliveryJson = (state: ReturnType<typeof outboundStore.rounds> extends Map<string, infer T> ? T | undefined : never) => state === undefined ? null : serializeDelivery(state)
    const nextBefore = rounds.length === limit ? rounds.at(-1)!.started_at : null
    const counts = agentSteps.counts(rounds.map((round) => round.id))
    // Cards belong to the round that dispatched them; progress is read now.
    // Only the main chat shows them, and only to readers of it.
    const showCards = task.kind === 'main' && tasks.canReadTask(task.id, user.id) && rounds.length > 0
    const cardRows = showCards
      ? db.raw
        .prepare(`SELECT * FROM tasks WHERE parent_id = ? AND kind = 'task' AND deleted_at IS NULL AND batch_id IN (${rounds.map(() => '?').join(', ')}) ORDER BY created_at, rowid`)
        .all(task.id, ...rounds.map((round) => round.id)) as unknown as TaskRow[]
      : []
    const cardsByRound = new Map<string, TaskRow[]>()
    for (const card of cardRows) cardsByRound.set(card.batch_id!, [...(cardsByRound.get(card.batch_id!) ?? []), card])
    const stepTotals = new Map<string, { done: number; total: number }>()
    if (cardRows.length > 0) {
      const rows = db.raw
        .prepare(`SELECT task_id, COUNT(*) AS total, SUM(CASE WHEN status IN ('done', 'skipped') THEN 1 ELSE 0 END) AS done FROM steps WHERE task_id IN (${cardRows.map(() => '?').join(', ')}) GROUP BY task_id`)
        .all(...cardRows.map((card) => card.id)) as unknown as { task_id: string; done: number; total: number }[]
      for (const row of rows) stepTotals.set(row.task_id, { done: row.done, total: row.total })
    }
    const body = {
      liveFrom,
      lastSeq,
      nextBefore,
      rounds: rounds.map((round) => ({
        round: {
          id: round.id,
          status: round.status,
          startedAt: new Date(round.started_at).toISOString(),
          finishedAt: round.finished_at === null ? null : new Date(round.finished_at).toISOString(),
          summary: round.summary ? JSON.parse(round.summary) : null,
          refTaskId: round.ref_task_id,
          sentToMain: round.sent_to_main === 1,
        },
        stepCount: stepVisibleTo(user.id, round.agent_user_id ?? task.user_id) && counts.get(round.id) ? counts.get(round.id) : null,
        ...(showCards ? {
          tasks: (cardsByRound.get(round.id) ?? []).map((card) => ({
            id: card.id,
            title: card.title,
            status: card.status,
            ...(stepTotals.has(card.id) ? { ...stepTotals.get(card.id)! } : {}),
          })),
        } : {}),
        user: users.get(round.id) ?? null,
        delivery: deliveryJson(deliveries.get(round.id)),
        bubbles: (byRound.get(round.id) ?? []).map((bubble) => {
          const deliverable = bubble.deliverable_id ? deliverables.get(bubble.deliverable_id) : undefined
          const parsed = bubble.card ? JSON.parse(bubble.card) as { source?: NotificationSource } : undefined
          const { source: rawSource, ...card } = parsed ?? {}
          const cardView = bubble.type === 'card' ? cards.display(user.id, bubble.id) : undefined
          return {
            id: bubble.id,
            roundId: bubble.round_id,
            type: bubble.type,
            text: bubble.text,
            ...(deliverable ? { deliverable: { id: deliverable.id, name: deliverable.name, size: deliverable.size, mime: deliverable.mime } } : {}),
            ...(deliverable ? { deliverableSize: deliverable.size, deliverableMime: deliverable.mime } : {}),
            ...(bubble.deliverable_id ? { deliverableId: bubble.deliverable_id } : {}),
            ...(bubble.page_id ? { pageId: bubble.page_id } : {}),
            ...(bubble.file_path ? { filePath: bubble.file_path } : {}),
            ...(bubble.question_id ? { questionId: bubble.question_id } : {}),
            ...(bubble.type === 'card' ? { cardView } : Object.keys(card).length > 0 ? { card } : {}),
            ...(rawSource ? { source: visibleSource(user.id, rawSource.type === 'group' ? rawSource.id : null, rawSource.type === 'dm' ? rawSource.id : null) } : {}),
            ...(bubble.channel ? { channel: bubble.channel } : {}),
            ...(bubbleDeliveries.has(bubble.id) ? { delivery: deliveryJson(bubbleDeliveries.get(bubble.id)) } : {}),
            createdAt: new Date(bubble.created_at).toISOString(),
          }
        }),
      })),
    }
    const etag = `W/"${user.id}:${createHash('sha256').update(JSON.stringify(body)).digest('base64url')}"`
    reply.header('cache-control', 'private, no-cache').header('vary', 'Cookie').header('etag', etag)
    if (request.headers['if-none-match'] === etag) return reply.code(304).send()
    return body
  })


  // ---- round steps ----------------------------------------------------
  app.get<{ Params: { id: string; roundId: string } }>('/api/tasks/:id/rounds/:roundId/steps', async (request) => {
    const user = requireUser(request)
    const task = tasks.owned(request.params.id, user)
    const round = db.round(request.params.roundId)
    if (!round || round.task_id !== task.id) throw new HttpError(404, 'not_found', 'round not found')
    if (!stepVisibleTo(user.id, round.agent_user_id ?? task.user_id)) throw new HttpError(403, 'forbidden', '别人的噜噜，看不了这一轮的过程')
    return { steps: agentSteps.list(task.id, round.id).map((step) => ({ ...step, detail: null })) }
  })

  app.get<{ Params: { id: string; stepId: string } }>('/api/tasks/:id/steps/:stepId', async (request) => {
    const user = requireUser(request)
    const task = tasks.owned(request.params.id, user)
    const step = agentSteps.wire(task.id, request.params.stepId)
    if (!step) throw new HttpError(404, 'not_found', 'step not found')
    if (!stepVisibleTo(user.id, step.ownerUserId)) throw new HttpError(403, 'forbidden', '别人的噜噜，看不了这一步')
    return { step }
  })

  app.post<{ Params: { id: string; roundId: string } }>('/api/tasks/:id/rounds/:roundId/retry', async (request, reply) => {
    const user = requireUser(request)
    const task = db.task(request.params.id)
    // Read-only project members should learn nothing about rounds they cannot own.
    if (!task || task.user_id !== user.id) throw new HttpError(404, 'not_found', '没有这个对话')
    const result = outboundStore.retryRound(task.id, request.params.roundId, user.id)
    if (result === 'none') throw new HttpError(404, 'not_found', '这一轮没有要重发的消息')
    if (result === 'busy') return reply.code(409).send({ error: { code: 'conflict', message: '还有消息在发，稍后再试' } })
    void outbound.announce(task.id, request.params.roundId)
    const reset = db.raw.prepare("SELECT MIN(id) AS id FROM outbound_deliveries WHERE task_id = ? AND round_id = ? AND message_id IS NOT NULL AND status = 'queued' GROUP BY message_id").all(task.id, request.params.roundId) as unknown as { id: string }[]
    for (const entry of reset) {
      const row = outboundStore.get(entry.id)
      if (row) void outbound.announceRow(row)
    }
    deliveryWorker?.wake()
    return { retried: true }
  })
  // ---- tasks ----------------------------------------------------------

  app.get<{ Querystring: { status?: string; limit?: string; before?: string; q?: string } }>('/api/tasks', async (request) => {
    const user = requireUser(request)
    const status = typeof request.query.status === 'string' ? (request.query.status as TaskStatus) : undefined
    const before = request.query.before === undefined ? undefined : Number(request.query.before)
    const q = typeof request.query.q === 'string' ? request.query.q.trim().slice(0, 100) : ''
    return {
      tasks: tasks.list(user, {
        ...(status ? { status } : {}),
        ...(q ? { q } : {}),
        limit: clampInt(request.query.limit, 50, 200),
        ...(before !== undefined && Number.isFinite(before) ? { before } : {}),
      }),
    }
  })

  app.post<{ Body: { prompt?: unknown; attachments?: unknown; projectId?: unknown } }>('/api/tasks', async (request, reply) => {
    const user = requireUser(request)
    if (user.id === 'ops') throw new HttpError(400, 'invalid_input', 'log in as a user to create tasks')
    const prompt = optionalString(request.body?.prompt, MAX_PROMPT) ?? ''
    if (prompt === '') throw new HttpError(400, 'invalid_input', 'prompt is required')
    const projectId = optionalString(request.body?.projectId, 64)
    if (projectId) {
      const project = db.project(projectId)
      if (!project) throw new HttpError(404, 'not_found', 'project not found')
      if (!db.projectMember(projectId, user.id)) throw new HttpError(404, 'not_found', 'project not found')
    }
    const attachments = parseUploads(request.body?.attachments, { allowStaging: true })?.slice(0, 10)
    const main = db.ensureMainTask(user.id)
    const task = await tasks.create(user, {
      prompt,
      kind: 'side',
      parentId: main.id,
      ...(projectId ? { projectId } : {}),
      ...(attachments?.length ? { attachments } : {}),
    })
    const fresh = db.task(task.id) ?? task
    markWebMessage(fresh.id, user.id)
    return reply.code(fresh.status === 'queued' ? 202 : 201).send({
      task: { id: fresh.id, status: fresh.status, queuePosition: fresh.queue_position, createdAt: new Date(fresh.created_at).toISOString() },
    })
  })

  app.get<{ Params: { id: string }; Querystring: { limit?: string; before?: string; since?: string; peek?: string } }>('/api/tasks/:id', async (request) => {
    const user = requireUser(request)
    const beforeValue = Number(request.query.before)
    const since = request.query.since === undefined ? undefined : Number(request.query.since)
    const view = await tasks.view(
      user,
      request.params.id,
      {
        limit: clampInt(request.query.limit, 100, 200),
        ...(Number.isFinite(beforeValue) && beforeValue > 0 ? { before: beforeValue } : {}),
      },
      since !== undefined && Number.isFinite(since) ? since : undefined,
      request.query.peek === '1',
    )
    if (request.query.before !== undefined) return view
    if (db.user(db.task(view.task.id)?.user_id ?? '')?.suggest_followups !== 1) return view
    const newest = db.rounds(view.task.id)[0]
    const items = newest ? db.roundFollowUps(newest.id) : []
    return items.length > 0 && newest ? { ...view, followUps: { roundId: newest.id, items } } : view
  })
  app.post<{ Params: { id: string }; Body: { seq?: unknown } }>('/api/tasks/:id/read', async (request) => {
    const user = requireUser(request)
    const seq = Number(request.body?.seq)
    if (!Number.isFinite(seq) || seq < 0) throw new HttpError(400, 'invalid_input', 'seq must be a non-negative number')
    return tasks.confirm(user, request.params.id, Math.floor(seq))
  })
  app.post<{ Params: { id: string } }>('/api/tasks/:id/warm', async (request) => {
    const user = requireUser(request)
    return tasks.warm(user, request.params.id)
  })

  app.post<{ Body: { kind?: unknown; source?: unknown; surface?: unknown } }>('/api/suggest/telemetry', async (request) => {
    const user = requireUser(request)
    const { kind, source, surface } = request.body ?? {}
    if (kind !== 'shown' && kind !== 'accepted') throw new HttpError(400, 'invalid_input', 'kind must be shown or accepted')
    if (!['history', 'followup', 'autocomplete'].includes(String(source))) throw new HttpError(400, 'invalid_input', 'unknown source')
    if (!['desktop', 'mobile'].includes(String(surface))) throw new HttpError(400, 'invalid_input', 'surface must be desktop or mobile')
    const props = { source: source as 'history' | 'followup' | 'autocomplete', surface: surface as 'desktop' | 'mobile' }
    if (kind === 'shown') analytics.track(user, 'suggest.shown', props, { userAgent: String(request.headers['user-agent'] ?? ''), path: '/chat' })
    else analytics.track(user, 'suggest.accepted', props, { userAgent: String(request.headers['user-agent'] ?? ''), path: '/chat' })
    return { ok: true }
  })

  app.patch<{ Params: { id: string }; Body: { title?: unknown; pinned?: unknown; archived?: unknown; memoryOff?: unknown } }>(
    '/api/tasks/:id',
    async (request) => {
      const user = requireUser(request)
      const { title, pinned, archived, memoryOff } = request.body ?? {}
      if (title === undefined && pinned === undefined && archived === undefined && memoryOff === undefined) {
        throw new HttpError(400, 'invalid_input', 'nothing to change')
      }
      if (title !== undefined) {
        if (typeof title !== 'string') throw new HttpError(400, 'invalid_input', 'title must be a string')
        return { title: tasks.rename(user, request.params.id, title) }
      }
      if (pinned !== undefined) {
        if (typeof pinned !== 'boolean') throw new HttpError(400, 'invalid_input', 'pinned must be a boolean')
        tasks.setPinned(user, request.params.id, pinned)
        return { pinned }
      }
      if (archived !== undefined) {
        if (typeof archived !== 'boolean') throw new HttpError(400, 'invalid_input', 'archived must be a boolean')
        tasks.setArchived(user, request.params.id, archived)
        return { archived }
      }
      if (typeof memoryOff !== 'boolean') throw new HttpError(400, 'invalid_input', 'memoryOff must be a boolean')
      tasks.setMemoryOff(user, request.params.id, memoryOff)
      return { memoryOff }
    },
  )
  app.post<{ Params: { id: string }; Body: { text?: unknown; attachments?: unknown; clientId?: unknown; typing?: unknown } }>('/api/tasks/:id/messages', async (request, reply) => {

    const user = requireUser(request)
    const text = optionalString(request.body?.text, MAX_MESSAGE) ?? ''
    const clientId = optionalString(request.body?.clientId, 64)
    const attachments = parseUploads(request.body?.attachments, { allowStaging: true })?.slice(0, 10)
    const typing = typeof request.body?.typing === 'boolean' ? request.body.typing : undefined
    if (text === '' && (attachments?.length ?? 0) === 0) throw new HttpError(400, 'invalid_input', 'text is required')
    const result = await tasks.message(user, request.params.id, text, attachments, clientId, typing)
    markWebMessage(request.params.id, user.id)
    return reply.code(result.queued ? 202 : 202).send(result)
  })

  app.post<{ Params: { id: string }; Body: { hasText?: unknown } }>('/api/tasks/:id/typing', async (request) => {
    const user = requireUser(request)
    if (typeof request.body?.hasText !== 'boolean') throw new HttpError(400, 'invalid_input', 'hasText must be a boolean')
    tasks.typing(user, request.params.id, request.body.hasText)
    return { ok: true }
  })

  app.post<{ Params: { id: string }; Body: { roundId?: unknown } }>('/api/tasks/:id/to-main', async (request) => {
    const user = requireUser(request)
    const roundId = optionalString(request.body?.roundId, 64)
    if (roundId === undefined) throw new HttpError(400, 'invalid_input', 'roundId is required')
    return tasks.toMain(user, request.params.id, roundId)
  })

  app.post<{ Params: { id: string } }>('/api/tasks/:id/stop', async (request) => {
    const user = requireUser(request)
    tasks.stop(user, request.params.id)
    if (takeovers.release(request.params.id)) {
      const task = db.task(request.params.id)
      if (task) {
        void tasks.emit(task.id, 'browser.takeover', { taskId: task.id, state: 'end', by: '已停止' })
        void tasks.emit(task.id, 'task.status', { taskId: task.id, status: task.status })
      }
    }
    return { stopped: true }
  })

  app.post<{ Params: { id: string } }>('/api/tasks/:id/continue', async (request, reply) => {
    const user = requireUser(request)
    const task = tasks.owned(request.params.id, user, 'write')
    if (!['failed', 'interrupted', 'cancelled'].includes(task.status)) throw new HttpError(409, 'conflict', 'only stopped or interrupted tasks can continue')
    await tasks.message(user, task.id, '接着上次没做完的做，已经上传的文件都在，不用重来。')
    return reply.code(202).send({ resumed: true })
  })

  app.post<{ Params: { id: string } }>('/api/tasks/:id/retry', async (request, reply) => {
    const user = requireUser(request)
    const task = await tasks.retry(user, request.params.id)
    const fresh = db.task(task.id) ?? task
    markWebMessage(fresh.id, user.id)
    return reply.code(fresh.status === 'queued' ? 202 : 201).send({
      task: { id: fresh.id, status: fresh.status, queuePosition: fresh.queue_position, createdAt: new Date(fresh.created_at).toISOString() },
    })
  })

  // ---- browser takeover -------------------------------------------------

  const mayTakeOver = (task: TaskRow, user: SessionUser): boolean => user.id === task.user_id || user.id === 'ops'

  const takeoverView = (taskId: string) => {
    const state = takeovers.get(taskId)
    return state ? { active: true, by: state.username, since: new Date(state.since).toISOString() } : { active: false }
  }

  app.get<{ Params: { id: string } }>('/api/tasks/:id/browser/takeover', async (request) => {
    const user = requireUser(request)
    const task = tasks.owned(request.params.id, user)
    return takeoverView(task.id)
  })

  app.post<{ Params: { id: string } }>('/api/tasks/:id/browser/takeover', async (request) => {
    const user = requireUser(request)
    const task = tasks.owned(request.params.id, user)
    if (!mayTakeOver(task, user)) throw new HttpError(403, 'forbidden', '只有对话的主人能接管浏览器')
    if (!['running', 'waiting_user', 'done', 'interrupted'].includes(task.status)) {
      throw new HttpError(409, 'conflict', '对话还没开始或刚排队，等噜噜用到浏览器再接管')
    }
    await exec.browserState(task.id).catch(() => {
      throw new HttpError(409, 'conflict', '噜噜还没打开浏览器，先让它打开网页')
    })
    const state = takeovers.claim(task.id, user.id, user.displayName || user.username, (expired) => {
      void tasks.emit(task.id, 'browser.takeover', {
        taskId: task.id,
        state: 'end',
        by: expired.username,
        durationMs: Date.now() - expired.since,
      })
      const fresh = db.task(task.id)
      if (fresh) void tasks.emit(task.id, 'task.status', { taskId: task.id, status: fresh.status })
    })
    await tasks.emit(task.id, 'browser.takeover', { taskId: task.id, state: 'start', by: state.username })
    await tasks.emit(task.id, 'task.status', { taskId: task.id, status: task.status, detail: '你在操作浏览器' })
    return takeoverView(task.id)
  })

  app.post<{ Params: { id: string }; Body: { note?: unknown } }>('/api/tasks/:id/browser/handover', async (request) => {
    const user = requireUser(request)
    const task = tasks.owned(request.params.id, user, 'write')
    const state = takeovers.get(task.id)
    if (state && state.userId !== user.id && !mayTakeOver(task, user)) {
      throw new HttpError(403, 'forbidden', `${state.username} 正在操作浏览器，让 TA 交还`)
    }
    const url = state ? await exec.browserState(task.id).then((current) => current.url).catch(() => '') : ''
    const note = optionalString(request.body?.note, 2_000)?.trim() ?? ''
    const text = `用户刚操作过浏览器，当前页面是 ${url || '不知道（页面可能关了）'}${note ? `。用户说：${note}` : ''}。接着做，需要时先看一眼当前页面再动手。`
    // Queue the message before releasing: the waiting tool wakes on release and
    // must already see the handover note, or the turn can settle and tear down
    // the page the user just filled in.
    await tasks.message(user, task.id, text)
    const ended = takeovers.release(task.id)
    if (ended && state) {
      await tasks.emit(task.id, 'browser.takeover', {
        taskId: task.id,
        state: 'end',
        by: state.username,
        durationMs: Date.now() - state.since,
      })
    }
    return { released: ended, url }
  })

  app.register(async (wsapp) => {
    const relay = (socket: WebSocket, url: string): void => {
      const upstream = new WebSocket(url, { headers: exec.sandboxHeaders() })
      upstream.on('error', () => {
        if (socket.readyState === WebSocket.OPEN) socket.close(1011, 'browser relay failed')
      })
      const early: { data: Buffer | ArrayBuffer | Buffer[]; isBinary: boolean }[] = []
      let open = false
      socket.on('message', (data, isBinary) => {
        if (open) upstream.send(data, { binary: isBinary })
        else if (early.length < 64) early.push({ data: data as Buffer, isBinary })
      })
      upstream.on('open', () => {
        open = true
        for (const message of early.splice(0)) upstream.send(message.data, { binary: message.isBinary })
      })
      // Propagate a slow client back to sandboxd so its auto quality can see
      // the backlog instead of buffering the whole stream in this process.
      let draining: ReturnType<typeof setInterval> | undefined
      const resume = (): void => {
        if (socket.bufferedAmount > 64 * 1024) return
        clearInterval(draining)
        draining = undefined
        upstream.resume()
      }
      upstream.on('message', (data, isBinary) => {
        if (socket.readyState !== WebSocket.OPEN) return
        socket.send(data, { binary: isBinary })
        if (socket.bufferedAmount > 512 * 1024 && draining === undefined) {
          upstream.pause()
          draining = setInterval(resume, 250)
        }
      })
      upstream.on('close', (code, reason) => {
        if (socket.readyState === WebSocket.OPEN) socket.close(code === 1000 ? 1000 : 1011, reason.toString().slice(0, 120))
      })
      socket.on('close', () => {
        clearInterval(draining)
        upstream.close()
      })
      socket.on('error', () => {
        clearInterval(draining)
        upstream.close()
      })
    }
    wsapp.get<{ Params: { id: string }; Querystring: { quality?: string } }>('/api/tasks/:id/browser/screen', { websocket: true }, async (socket, request) => {
      // Same-origin pages only; the direct lane is excused by its ticket.
      const wsOrigin = String(request.headers.origin ?? '').replace(/\/$/, '')
      if (wsOrigin !== '' && !config.appOrigins.includes(wsOrigin)) {
        socket.close(1008, 'cross-site origin')
        return
      }
      const user = requireUser(request)
      const task = tasks.owned(request.params.id, user)
      const quality = request.query.quality === 'high' || request.query.quality === 'smooth' ? request.query.quality : 'auto'
      relay(socket, `${config.execUrl.replace(/^http/, 'ws')}/browser/${encodeURIComponent(task.id)}/screencast?quality=${quality}`)
    })

    wsapp.get<{ Params: { id: string } }>('/api/tasks/:id/browser/input', { websocket: true }, async (socket, request) => {
      // Same-origin pages only; the direct lane is excused by its ticket.
      const wsOrigin = String(request.headers.origin ?? '').replace(/\/$/, '')
      if (wsOrigin !== '' && !config.appOrigins.includes(wsOrigin)) {
        socket.close(1008, 'cross-site origin')
        return
      }
      const user = requireUser(request)
      const task = tasks.owned(request.params.id, user, 'write')
      const state = takeovers.get(task.id)
      if (!state) {
        socket.close(1008, 'take over first')
        return
      }
      if (state.userId !== user.id && !mayTakeOver(task, user)) {
        socket.close(1008, `${state.username} is operating`)
        return
      }
      relay(socket, `${config.execUrl.replace(/^http/, 'ws')}/browser/${encodeURIComponent(task.id)}/input`)
    })
  })

  app.delete<{ Params: { id: string } }>('/api/tasks/:id', async (request) => {
    const user = requireUser(request)
    await tasks.remove(user, request.params.id)
    return { deleted: true }
  })

  app.get('/api/preview-origin', async (request) => {
    requireUser(request)
    return { origin: previewOriginFor(request, config, publicEnabled) }
  })

  // Whether the preview for this URL opens: a down gate or a 403 (wrong
  // origin, expired grant) leaves an iframe blank with no error of its own.
  app.get<{ Querystring: { url?: string } }>('/api/preview-health', async (request) => {
    requireUser(request)
    const origin = previewOriginFor(request, config, publicEnabled)
    if (!origin) return { ok: false, status: 0 }
    let target = `${origin}/__health`
    try {
      const parsed = new URL(request.query.url ?? '')
      if (parsed.origin === origin) target = parsed.toString()
    } catch {
      // No URL or a broken one: the health path alone still proves the gate.
    }
    const result = await fetch(target, { signal: AbortSignal.timeout(3_000) })
      .then((response) => ({ ok: response.ok, status: response.status }))
      .catch(() => ({ ok: false, status: 0 }))
    return result
  })

  app.post<{ Params: { id: string }; Body: { pageId?: unknown; file?: unknown } }>('/api/tasks/:id/preview', async (request) => {
    const user = requireUser(request)
    // Links follow where the app was opened: the entry list says which
    // preview origin that page may frame, so the two sides cannot drift.
    const published = await tasks.preview(
      user,
      request.params.id,
      typeof request.body?.pageId === 'string' ? request.body.pageId : undefined,
      typeof request.body?.file === 'string' ? request.body.file : undefined,
      previewOriginFor(request, config, publicEnabled),
    )
    armPreviews()
    return published
  })
  app.get<{ Querystring: { after?: string } }>('/api/events', async (request, reply) => {
    const user = requireUser(request)
    const sessionId = user.id === 'ops' || viaTicket.has(request) ? null : await auth.sessionId(request.headers)
    const cursor = String(request.headers['last-event-id'] ?? request.query.after ?? '')
    const [generation = '', cursorSeq = cursor] = cursor.includes(':') ? cursor.split(':') : ['', cursor]
    const stale = cursor !== '' && (!cursor.includes(':') || generation !== userEvents.generation)
    const afterRaw = Number(cursorSeq)
    const resumed = cursor !== '' && !stale && Number.isFinite(afterRaw) && afterRaw >= 0
    const after = resumed ? afterRaw : 0
    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, SSE_HEADERS)
    raw.write('retry: 2000\n\n')
    let closed = false
    let heartbeat: ReturnType<typeof setInterval> | undefined
    const frame = (event: { seq: number; kind: string; payload: unknown; at: number }): void => {
      if (closed || raw.writableEnded) return
      raw.write(`id: ${userEvents.generation}:${event.seq}\ndata: ${JSON.stringify(event)}\n\n`)
      // A tab far behind recovers by cursor instead of piling bytes in memory.
      if (raw.writableLength > 256 * 1024) {
        raw.destroy()
        close()
      }
    }
    const subscription = userEvents.subscribe(user.id, resumed ? after : null, (events) => {
      for (const event of events) frame(event)
    })
    const evict = (): void => {
      if (!closed) raw.write('event: evicted\ndata: {}\n\n')
      close()
    }
    const restart = (done: () => void): void => {
      if (closed || raw.writableEnded || raw.destroyed) return done()
      raw.write('event: restart\ndata: {"kind":"restart"}\n\n', done)
    }
    const unregister = registerStream(user.id, sessionId, () => close(), evict, restart)
    // A fresh tab starts at the current cursor; the ring is only for a resume.
    if (!resumed && !stale) raw.write(`id: ${userEvents.generation}:${userEvents.seq}\nevent: boot\ndata: {}\n\n`)
    if (user.role === 'admin') armAdmin()
    if (subscription.gap || stale) {
      raw.write(`id: ${userEvents.generation}:${userEvents.seq}\nevent: resync\ndata: {"seq":${userEvents.seq}}\n\n`)
    }
    if (resumed && !subscription.gap) for (const event of subscription.replay) frame(event)
    heartbeat = setInterval(() => {
      if (closed || raw.writableEnded || raw.destroyed) {
        close()
        return
      }
      if (sessionId !== null && !db.authSession(sessionId)) {
        close()
        return
      }
      try {
        raw.write(`: keepalive ${Date.now()}\n\n`)
      } catch {
        close()
      }
    }, HEARTBEAT_MS)
    heartbeat.unref()
    function close(): void {
      if (closed) return
      closed = true
      if (heartbeat !== undefined) clearInterval(heartbeat)
      subscription.unsubscribe()
      unregister()
      if (user.role === 'admin') armAdmin()
      raw.end()
    }
    request.raw.on('close', close)
  })

  app.get<{ Params: { id: string }; Querystring: { after?: string; history?: string; limit?: string } }>(
    '/api/tasks/:id/events/history',
    async (request) => {
      const user = requireUser(request)
      const task = tasks.owned(request.params.id, user)
      const rawCursor = String(request.headers['last-event-id'] ?? request.query.after ?? 0)
      const after = Number(rawCursor.includes(':') ? rawCursor.split(':').pop() : rawCursor)
      const events = (await log.history(task.id, Number.isFinite(after) ? after : 0, undefined, clampInt(request.query.limit, 500, 2_000)))
        .filter((event) => event.kind !== 'activity.step' || stepVisibleTo(user.id, (event.payload as EventPayloads['activity.step']).step.ownerUserId))
      return { events, lastSeq: await log.seq(task.id) }
    },
  )

  app.get<{ Params: { id: string }; Querystring: { after?: string; until?: string } }>('/api/tasks/:id/events', async (request, reply) => {
    const user = requireUser(request)
    const task = tasks.owned(request.params.id, user)
    const afterRaw = String(request.headers['last-event-id'] ?? request.query.after ?? '0')
    const after = Number(afterRaw.includes(':') ? afterRaw.split(':').pop() : afterRaw)
    const cursor = Number.isFinite(after) && after > 0 ? after : 0
    const untilRaw = Number(request.query.until)
    const until = Number.isFinite(untilRaw) && untilRaw > 0 ? untilRaw : undefined

    const sessionId = user.id === 'ops' || viaTicket.has(request) ? null : await auth.sessionId(request.headers)
    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, SSE_HEADERS)
    raw.write('retry: 2000\n\n')
    const watchers = viewers.get(task.id) ?? new Set<string>()
    watchers.add(user.id)
    viewers.set(task.id, watchers)
    let lastSent = cursor
    let caughtUp = false
    let closed = false
    let streamCounted = false
    let heartbeat: ReturnType<typeof setInterval> | undefined
    const pending: AnyCellarEvent[] = []
    const send = (event: (typeof pending)[number]): void => {
      if (raw.writableEnded || event.seq <= lastSent) return
      if (until !== undefined && event.seq > until) return
      const hidden = event.kind === 'activity.step' && !stepVisibleTo(user.id, (event.payload as EventPayloads['activity.step']).step.ownerUserId)
      if (hidden) {
        lastSent = event.seq
        if (until !== undefined && event.seq >= until) close()
        return
      }
      raw.write(`id: ${userEvents.generation}:${event.seq}\ndata: ${JSON.stringify(event)}\n\n`)
      lastSent = event.seq
    }

    const unsubscribe = log.subscribe(task.id, (event) => {
      if (!caughtUp) {
        pending.push(event)
        return
      }
      send(event)
      if (until !== undefined && event.seq >= until) close()
    })
    const evict = (): void => {
      if (!closed) raw.write('event: evicted\ndata: {}\n\n')
      close()
    }
    const restart = (done: () => void): void => {
      if (closed || raw.writableEnded || raw.destroyed) return done()
      raw.write('event: server.restarting\ndata: {"kind":"server.restarting"}\n\n', done)
    }
    const unregister = registerStream(user.id, sessionId, () => close(), evict, restart)
    function close(): void {
      if (closed) return
      closed = true
      if (heartbeat !== undefined) clearInterval(heartbeat)
      unsubscribe()
      unregister()
      if (streamCounted) log.streamClosed(task.id)
      const set = viewers.get(task.id)
      set?.delete(user.id)
      if (set?.size === 0) viewers.delete(task.id)
      if (raw.writableEnded) raw.destroy()
      else raw.end()
    }
    // Before the replay: the client may leave while pages are still loading.
    // The response can also die on its own; both ends share the one close().
    request.raw.on('close', close)
    raw.on('close', close)
    raw.on('error', close)
    if (request.raw.destroyed || raw.destroyed || raw.writableEnded) {
      close()
      return
    }
    try {
      // One history call is capped; replay the rest in pages instead of waiting
      // for new writes. `send` drops duplicates that arrive in between. A page
      // can come back short on corrupt lines, so keep going until the snapshot
      // is covered instead of trusting one short batch.
      // Nobody reads this task yet: the client can re-warm from the first frame.
      const fresh = !log.streamOpen(task.id)
      log.streamOpened(task.id)
      streamCounted = true
      let replay = cursor
      while (!closed && !raw.writableEnded) {
        const batch = await log.history(task.id, replay, until)
        if (batch.length === 0) break
        for (const event of batch) {
          send(event)
          replay = event.seq
        }
      }
      caughtUp = true
      for (const event of pending.sort((left, right) => left.seq - right.seq)) send(event)
      if (closed || raw.writableEnded || raw.destroyed) {
        close()
        return
      }
      if (fresh) raw.write('event: boot\ndata: {}\n\n')
      if (until !== undefined && lastSent >= until) {
        close()
        return
      }
    } catch {
      close()
      return
    }
    // The client may have left during the replay; its close already ran
    // before the heartbeat existed, so do not arm one now.
    if (closed || raw.writableEnded || raw.destroyed) {
      close()
      return
    }

    heartbeat = setInterval(() => {
      if (closed || raw.writableEnded || raw.destroyed) {
        close()
        return
      }
      if (sessionId !== null && !db.authSession(sessionId)) {
        close()
        return
      }
      if (!taskRecipients(task.id).includes(user.id)) {
        close()
        return
      }
      try {
        raw.write(`: keepalive ${Date.now()}\n\n`)
      } catch {
        close()
      }
    }, HEARTBEAT_MS)
    heartbeat.unref()
  })

  app.get<{ Params: { id: string }; Querystring: { token?: string } }>('/api/deliverables/id/:id/download', async (request, reply) => {
    const user = requireUser(request)
    const file = await tasks.deliverable(user, request.params.id, request.query.token)
    const info = await stat(file.file).catch(() => undefined)
    if (!info?.isFile()) throw new HttpError(404, 'not_found', 'file is gone')
    const prepared = prepareContent(request, reply, { size: info.size, mtimeMs: info.mtimeMs, cache: 'private, no-cache', type: file.mime, name: file.name, inline: false })
    if (prepared.status === 304 || prepared.status === 416) return reply.send()
    return reply.send(createReadStream(file.file, prepared.status === 206 ? { start: prepared.start, end: prepared.end } : undefined))
  })

  app.get<{ Params: { id: string }; Querystring: { page?: string } }>('/api/deliverables/id/:id/preview', async (request, reply) => {
    const user = requireUser(request)
    const file = await tasks.deliverable(user, request.params.id)
    const info = await stat(file.file).catch(() => undefined)
    if (!info?.isFile()) throw new HttpError(404, 'not_found', 'file is gone')
    const ext = path.extname(file.name).slice(1).toLowerCase()
    if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp'].includes(ext)) {
      const page = Number(request.query.page ?? '1')
      if (!Number.isInteger(page) || page < 1) throw new HttpError(400, 'invalid_input', '页码要从 1 开始')
      const rendered = await renderDocumentPage(file.file, officeCacheDir, 'office', config.officeUrl.replace(/\/+$/, ''), page)
      return reply
        .header('content-type', 'image/png')
        .header('x-page-count', String(rendered.pages))
        .header('x-page', String(rendered.page))
        .header('cache-control', 'private, no-cache')
        .send(createReadStream(rendered.file))
    }
    const type = file.mime
    const safeInline = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'application/pdf', 'text/plain'].includes(type)
    reply.header('x-content-type-options', 'nosniff')
    if (!safeInline) reply.header('content-security-policy', "sandbox; default-src 'none'")
    const prepared = prepareContent(request, reply, { size: info.size, mtimeMs: info.mtimeMs, cache: 'private, no-cache', type, name: file.name, inline: safeInline })
    if (prepared.status === 304 || prepared.status === 416) return reply.send()
    return reply.send(createReadStream(file.file, prepared.status === 206 ? { start: prepared.start, end: prepared.end } : undefined))
  })

  app.post<{ Params: { id: string } }>('/api/tasks/:id/share', async (request) => {
    const user = requireUser(request)
    const token = await tasks.share(user, request.params.id)
    return { token, url: `/shared/${token}` }
  })

  app.delete<{ Params: { id: string }; Querystring: { all?: string } }>('/api/tasks/:id/share', async (request) => {
    const user = requireUser(request)
    tasks.unshare(user, request.params.id, request.query.all === '1')
    return { ok: true }
  })

  app.get<{ Params: { token: string } }>('/api/shared/:token', async (request) => {
    const user = requireUser(request)
    return tasks.shared(user, request.params.token)
  })

  // ---- schedules ------------------------------------------------------

  const ownSchedule = (request: FastifyRequest, id: string) => {
    const user = requireUser(request)
    const row = db.schedule(id)
    if (!row || (row.user_id !== user.id && user.role !== 'admin')) throw new HttpError(404, 'not_found', 'schedule not found')
    return { user, row }
  }

  const cronOf = (body: { cron?: unknown }): string => {
    const cron = optionalString(body.cron, 120) ?? ''
    try {
      parseCron(cron)
    } catch (error) {
      throw new HttpError(400, 'invalid_input', error instanceof Error ? error.message : 'bad cron')
    }
    return cron
  }

  const timezoneOf = (raw: unknown): string => {
    const timezone = optionalString(raw, 60) ?? 'Asia/Shanghai'
    try {
      assertTimezone(timezone)
    } catch {
      throw new HttpError(400, 'invalid_input', `unknown timezone ${timezone}`)
    }
    return timezone
  }

  const scheduleView = (row: ScheduleRow | undefined, viewer?: UserRow) => {
    if (!row) return null
    const owner = viewer && viewer.id === row.user_id ? viewer : db.user(row.user_id)
    return {
      id: row.id,
      title: row.title,
      prompt: row.prompt,
      cron: row.cron,
      timezone: row.timezone,
      status: row.status,
      once: row.once === 1,
      nextRunAt: row.next_run_at === null ? null : new Date(row.next_run_at).toISOString(),
      lastRunAt: row.last_run_at === null ? null : new Date(row.last_run_at).toISOString(),
      sourceTaskId: row.source_task_id,
      owner: owner ? { username: owner.username, displayName: owner.display_name } : null,
      createdAt: new Date(row.created_at).toISOString(),
      runs: db.scheduleRuns(row.id, 10).map((run) => ({
        id: run.id,
        taskId: run.task_id,
        status: run.status,
        error: run.error,
        scheduledFor: new Date(run.scheduled_for).toISOString(),
        createdAt: new Date(run.created_at).toISOString(),
      })),
    }
  }

  const checkScheduleQuota = (userId: string): void => {
    if (db.activeScheduleCount(userId) >= config.maxActiveSchedules) {
      throw new HttpError(429, 'quota_exceeded', `每人最多保留 ${config.maxActiveSchedules} 个启用中的定时，先暂停或删掉一个`)
    }
  }

  const checkScheduleRate = (cron: string, timezone: string): void => {
    if (tooFrequent(cron, timezone, config.minScheduleIntervalMinutes)) {
      throw new HttpError(400, 'invalid_input', `定时最短间隔 ${config.minScheduleIntervalMinutes} 分钟，这个 cron 太频繁`)
    }
  }

  app.get('/api/schedules', async (request) => {
    const user = requireUser(request)
    const viewer = db.user(user.id)
    return { schedules: db.schedulesByUser(user.id).map((row) => scheduleView(row, viewer)).filter(Boolean) }
  })

  app.withTypeProvider<ZodTypeProvider>().post<{ Body: { prompt?: unknown; title?: unknown; cron?: unknown; timezone?: unknown; sourceTaskId?: unknown; projectId?: unknown; once?: unknown } }>(
    '/api/schedules',
    { schema: { tags: [ACTION_TAG], summary: '新建定时，到点让噜噜做一件事', 'x-cost-credits': 0, body: z.object({ prompt: z.string().trim().min(1), title: z.string().optional(), cron: z.string().optional(), timezone: z.string().optional(), sourceTaskId: z.string().optional(), projectId: z.string().optional(), once: z.boolean().optional() }) } },
    async (request, reply) => {
      const user = requireUser(request)
      const prompt = optionalString(request.body?.prompt, MAX_PROMPT) ?? ''
      if (prompt === '') throw new HttpError(400, 'invalid_input', 'prompt is required')
      const cron = cronOf({ cron: request.body?.cron })
      const timezone = timezoneOf(request.body?.timezone)
      checkScheduleRate(cron, timezone)
      checkScheduleQuota(user.id)
      const nextRunAt = nextRunFor(cron, timezone, Date.now())
      if (nextRunAt === null) throw new HttpError(400, 'invalid_input', 'cron never fires')
      let attachments: string[] = []
      let sourceTaskId: string | undefined
      let sourceProjectId: string | null = null
      let sourceOwnerId: string | undefined
      if (typeof request.body?.sourceTaskId === 'string') {
        const source = db.task(request.body.sourceTaskId)
        if (source && source.user_id === user.id) {
          sourceTaskId = source.id
          sourceOwnerId = source.user_id
          sourceProjectId = source.project_id
          const lastUser = db.messages(source.id).filter((message) => message.role === 'user').at(-1)
          attachments = jsonStrings(lastUser?.attachments).map(normalizeUpload).filter((file): file is string => file !== undefined)
        }
      }
      const projectId = typeof request.body?.projectId === 'string' ? request.body.projectId : sourceProjectId
      if (typeof request.body?.projectId === 'string') {
        const project = db.project(request.body.projectId)
        if (!project || !db.projectRole(project.id, user.id)) {
          throw new HttpError(404, 'not_found', 'project not found')
        }
      }
      const title = optionalString(request.body?.title, 120) ?? (prompt.replace(/\s+/g, ' ').trim().slice(0, 60) || '定时')
      const scheduleId = crypto.randomUUID()
      if (sourceTaskId && sourceOwnerId && attachments.length > 0) {
        const dir = paths.scheduleFiles(user.id, scheduleId)
        await mkdir(dir, { recursive: true })
        await chmod(path.dirname(dir), 0o700).catch(() => undefined)
        await Promise.all(attachments.map(async (file) => {
          try {
            const from = await openRegularInside(paths.task(sourceOwnerId, sourceTaskId), file)
            const root = await openRoot(dir)
            try {
              const to = await openFile(`/proc/self/fd/${root.dir.fd}/${path.basename(file)}`, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o666)
              try {
                await pipeline(from.handle.createReadStream({ autoClose: false }), to.createWriteStream())
              } finally {
                await to.close()
              }
            } finally {
              await root.dir.close()
              await from.handle.close().catch(() => undefined)
            }
          } catch (error) {
            console.warn(`[schedules] skip attachment ${file}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }))
      }
      const row = db.createSchedule({
        id: scheduleId,
        userId: user.id,
        title,
        prompt,
        attachments,
        cron,
        timezone,
        nextRunAt,
        once: request.body?.once === true,
        ...(sourceTaskId ? { sourceTaskId } : {}),
        ...(projectId ? { projectId } : {}),
      })
      scheduler.wake()
      return reply.code(201).send({ schedule: scheduleView(row) })
    },
  )

  app.get<{ Params: { id: string } }>('/api/schedules/:id', async (request) => {
    const { row } = ownSchedule(request, request.params.id)
    return { schedule: scheduleView(row) }
  })

  app.withTypeProvider<ZodTypeProvider>().patch<{ Params: { id: string }; Body: { status?: unknown; title?: unknown; prompt?: unknown; cron?: unknown; timezone?: unknown; once?: unknown } }>(
    '/api/schedules/:id',
    { schema: { tags: [ACTION_TAG], summary: '改定时、暂停或恢复', 'x-cost-credits': 0, params: z.object({ id: z.string().min(1) }), body: z.object({ status: z.enum(['active','paused']).optional(), title: z.string().optional(), prompt: z.string().optional(), cron: z.string().optional(), timezone: z.string().optional(), once: z.boolean().optional() }) } },
    async (request) => {
      const { row } = ownSchedule(request, request.params.id)
      const cron = request.body?.cron === undefined ? row.cron : cronOf(request.body)
      const timezone = request.body?.timezone === undefined ? row.timezone : timezoneOf(request.body.timezone)
      const status = request.body?.status === 'paused' || request.body?.status === 'active' ? request.body.status : row.status
      if (request.body?.cron !== undefined || request.body?.timezone !== undefined) checkScheduleRate(cron, timezone)
      if (status === 'active' && row.status !== 'active') checkScheduleQuota(row.user_id)
      const nextRunAt = status === 'active' ? nextRunFor(cron, timezone, Date.now()) : null
      db.updateSchedule(row.id, {
        cron,
        timezone,
        status,
        nextRunAt,
        ...(typeof request.body?.title === 'string' ? { title: request.body.title.slice(0, 120) } : {}),
        ...(typeof request.body?.prompt === 'string' && request.body.prompt.trim() !== '' ? { prompt: request.body.prompt.slice(0, MAX_PROMPT) } : {}),
        ...(typeof request.body?.once === 'boolean' ? { once: request.body.once } : {}),
      })
      scheduler.wake()
      return { schedule: scheduleView(db.schedule(row.id)!) }
    },
  )

  app.post<{ Params: { id: string } }>('/api/schedules/:id/run', async (request, reply) => {
    const { row } = ownSchedule(request, request.params.id)
    try {
      const run = await scheduler.runNow(row)
      return reply.code(202).send(run)
    } catch (error) {
      throw new HttpError(409, 'conflict', error instanceof Error ? error.message : 'cannot run now')
    }
  })

  app.withTypeProvider<ZodTypeProvider>().delete<{ Params: { id: string } }>('/api/schedules/:id', { schema: { tags: [ACTION_TAG], summary: '删掉一个定时', 'x-cost-credits': 0, params: z.object({ id: z.string().min(1) }) } }, async (request) => {
    const { row } = ownSchedule(request, request.params.id)
    db.deleteSchedule(row.id)
    scheduler.wake()
    await rm(paths.schedule(row.user_id, row.id), { recursive: true, force: true })
    return { deleted: true }
  })

  const FEEDBACK_IMAGE_MAX = 20 * 1024 * 1024
  const IN_APP_PATH = /^\/(?![\\/])[^\s\\\x00-\x1f]{0,299}$/

  const requireFeedbackImage = async (base: string, file: string): Promise<void> => {
    const opened = await openRegularInside(base, file).catch(() => undefined)
    if (!opened) throw new HttpError(400, 'invalid_input', `${file} 不是普通文件`)
    try {
      if (opened.size > FEEDBACK_IMAGE_MAX) throw new HttpError(400, 'invalid_input', `${file} 超过 20 MB`)
      if (!(await sniffImage(opened.handle).catch(() => undefined))) throw new HttpError(400, 'invalid_input', `${file} 不是图片`)
    } finally {
      await opened.handle.close().catch(() => undefined)
    }
  }

  const feedbackView = (row: FeedbackRow): Record<string, unknown> => ({
    id: row.id,
    text: row.text,
    page: row.page,
    appVersion: row.app_version,
    device: JSON.parse(row.device) as unknown,
    images: JSON.parse(row.images) as string[],
    status: row.status,
    note: row.note,
    user: { id: row.user_id, username: row.username, displayName: row.display_name },
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  })

  app.post<{ Body: { text?: unknown; page?: unknown; appVersion?: unknown; device?: unknown; images?: unknown } }>('/api/feedback', async (request) => {
    const user = requireUser(request)
    const text = typeof request.body?.text === 'string' ? request.body.text.trim() : ''
    if (text === '') throw new HttpError(400, 'invalid_input', '写点内容再发')
    if (text.length > 4_000) throw new HttpError(400, 'invalid_input', '最多 4000 字')
    const rawPage = typeof request.body?.page === 'string' ? request.body.page.trim() : undefined
    if (rawPage && !IN_APP_PATH.test(rawPage)) throw new HttpError(400, 'invalid_input', '来源页不是站内路径')
    const files = parseUploads(request.body?.images) ?? []
    if (files.length > 3) throw new HttpError(400, 'invalid_input', '最多 3 张图')
    const main = db.ensureMainTask(user.id)
    for (const file of files) await requireFeedbackImage(paths.task(user.id, main.id), file)
    const page = rawPage?.slice(0, 300) || undefined
    const appVersion = typeof request.body?.appVersion === 'string' ? request.body.appVersion.trim().slice(0, 100) : undefined
    const rawDevice = typeof request.body?.device === 'object' && request.body.device !== null ? request.body.device as Record<string, unknown> : {}
    const device: Record<string, unknown> = {}
    if (typeof rawDevice.userAgent === 'string') device.userAgent = rawDevice.userAgent.slice(0, 500)
    if (typeof rawDevice.width === 'number' && Number.isFinite(rawDevice.width)) device.width = rawDevice.width
    if (typeof rawDevice.height === 'number' && Number.isFinite(rawDevice.height)) device.height = rawDevice.height
    if (typeof rawDevice.dark === 'boolean') device.dark = rawDevice.dark
    const row = feedback.create({ id: randomUUID(), userId: user.id, text, ...(page ? { page } : {}), ...(appVersion ? { appVersion } : {}), device, images: files })
    return { feedback: feedbackView(row) }
  })

  const FEEDBACK_STATUS: readonly FeedbackStatus[] = ['new', 'seen', 'fixed', 'wontfix']
  app.get<{ Querystring: { status?: string; before?: string; limit?: string } }>('/api/admin/feedback', async (request) => {
    requireAdmin(request)
    const status = FEEDBACK_STATUS.find((one) => one === request.query.status)
    if (request.query.status !== undefined && status === undefined) throw new HttpError(400, 'invalid_input', 'unknown status')
    const [at, id] = (request.query.before ?? '').split(':')
    const before = at !== '' && id !== '' && at !== undefined && id !== undefined && Number.isFinite(Number(at)) ? { at: Number(at), id } : undefined
    const limit = Math.min(50, Math.max(1, Number(request.query.limit) || 20))
    const page = feedback.list({ ...(status ? { status } : {}), ...(before ? { before } : {}), limit })
    return { feedback: page.rows.map(feedbackView), next: page.next }
  })

  app.get<{ Params: { id: string } }>('/api/admin/feedback/:id', async (request) => {
    requireAdmin(request)
    const row = feedback.get(request.params.id)
    if (!row) throw new HttpError(404, 'not_found', 'feedback not found')
    return { feedback: feedbackView(row) }
  })

  app.get<{ Params: { id: string; n: string } }>('/api/admin/feedback/:id/image/:n', async (request, reply) => {
    requireAdmin(request)
    const row = feedback.get(request.params.id)
    if (!row) throw new HttpError(404, 'not_found', 'feedback not found')
    const file = (JSON.parse(row.images) as string[])[Number(request.params.n)]
    if (file === undefined) throw new HttpError(404, 'not_found', 'image not found')
    const main = db.ensureMainTask(row.user_id)
    const opened = await openRegularInside(paths.task(row.user_id, main.id), file).catch(() => undefined)
    if (!opened || opened.size > FEEDBACK_IMAGE_MAX) {
      await opened?.handle.close().catch(() => undefined)
      throw new HttpError(404, 'not_found', 'image not found')
    }
    const mime = await sniffImage(opened.handle).catch(() => undefined)
    reply.header('x-content-type-options', 'nosniff').header('cache-control', 'private, no-cache')
    if (mime === 'image/heic') {
      const jpeg = await opened.handle.readFile().then((buffer) => heicJpeg(buffer)).catch(() => undefined)
      await opened.handle.close()
      if (!jpeg) throw new HttpError(404, 'not_found', 'image not found')
      return reply.type('image/jpeg').send(jpeg)
    }
    if (!mime) {
      await opened.handle.close()
      throw new HttpError(404, 'not_found', 'image not found')
    }
    const stream = createReadStream(opened.path, { fd: opened.handle.fd, autoClose: false })
    stream.on('close', () => void opened.handle.close().catch(() => undefined))
    return reply.type(mime).send(stream)
  })

  app.patch<{ Params: { id: string }; Body: { status?: unknown; note?: unknown } }>('/api/admin/feedback/:id', async (request) => {
    requireAdmin(request)
    const status = FEEDBACK_STATUS.find((one) => one === request.body?.status)
    if (request.body?.status !== undefined && status === undefined) throw new HttpError(400, 'invalid_input', 'unknown status')
    const note = typeof request.body?.note === 'string' ? request.body.note.slice(0, 2_000) : undefined
    if (status === undefined && note === undefined) throw new HttpError(400, 'invalid_input', 'nothing to change')
    const row = feedback.update(request.params.id, { ...(status ? { status } : {}), ...(note !== undefined ? { note } : {}) })
    if (!row) throw new HttpError(404, 'not_found', 'feedback not found')
    return { feedback: feedbackView(row) }
  })

  app.get('/api/admin/schedules', async (request) => {
    requireAdmin(request)
    return { schedules: db.allSchedules().map((row) => scheduleView(row)) }
  })

  app.patch<{ Params: { id: string }; Body: { status?: unknown } }>('/api/admin/schedules/:id', async (request) => {
    requireAdmin(request)
    const row = db.schedule(request.params.id)
    if (!row) throw new HttpError(404, 'not_found', 'schedule not found')
    const status = request.body?.status === 'active' || request.body?.status === 'paused' ? request.body.status : row.status
    if (status === 'active' && row.status !== 'active') checkScheduleQuota(row.user_id)
    const nextRunAt = status === 'active' ? nextRunFor(row.cron, row.timezone, Date.now()) : null
    db.updateSchedule(row.id, { status, nextRunAt })
    scheduler.wake()
    return { schedule: scheduleView(db.schedule(row.id)!) }
  })

  // ---- data export -----------------------------------------------------

  app.get('/api/export', async (request, reply) => {
    const user = requireUser(request)
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13)
    reply.hijack()
    reply.raw.writeHead(200, {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="atelier-export-${user.username}-${stamp}.zip"`,
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    })
    await streamUserExport(db, paths, user, reply.raw).catch((error: unknown) => {
      app.log.warn({ error }, 'export stream failed')
      reply.raw.destroy(error instanceof Error ? error : new Error(String(error)))
    })
  })

  // ---- notifications --------------------------------------------------

  app.get<{ Querystring: { limit?: string; scope?: string } }>('/api/notifications', async (request) => {
    const user = requireUser(request)
    const system = request.query.scope === 'system'
    const agent = db.ensureAgent(user.id)
    const pet = agent.active_pet_id ? petRow(user.id, agent.active_pet_id) : undefined
    const rows = db.notifications(user.id, clampInt(request.query.limit, 50, 200), system)
    const groups = new Map<string, ReturnType<typeof db.groupById>>()
    const sources = new Map<string, NotificationSource | null>()
    const briefs = new Map<string, string>()
    const groupOf = (id: string): ReturnType<typeof db.groupById> => {
      if (!groups.has(id)) groups.set(id, db.groupById(id))
      return groups.get(id)
    }
    const sourceOf = (groupId: string | null, dmId: string | null): NotificationSource | null => {
      const key = `${groupId ?? ''}:${dmId ?? ''}`
      if (!sources.has(key)) sources.set(key, visibleSource(user.id, groupId, dmId))
      return sources.get(key)!
    }
    const briefOf = (taskId: string): string => {
      if (!briefs.has(taskId)) briefs.set(taskId, db.conversationBrief(taskId, user.id))
      return briefs.get(taskId)!
    }
    for (const row of rows) {
      if (row.kind === 'owner_brief' && row.read_at === null && row.task_id && briefOf(row.task_id) !== '') {
        db.markOwnerBriefRead(user.id, row.task_id)
        row.read_at = Date.now()
      }
    }
    const NAMED_TITLE: Partial<Record<string, RegExp>> = {
      group_invite: /「[^」]*」(?= *$)/,
      group_join: /「[^」]*」(?= *$)/,
      group_leave: /「[^」]*」(?= *$)/,
      group_owner: /你是「[^」]*」/,
      group_message: /在「[^」]*」(?=里(?:叫了你的噜噜|说话)$)/,
      group_mute: /^「[^」]*」/,
      owner_brief: /^去写「[^」]*」/,
    }
    return {
      unread: db.unreadNotifications(user.id, system),
      notifications: rows.map((row) => {
        // The row's avatar is the person who caused it, not the reader's own pet.
        const actor = row.actor_id ? db.user(row.actor_id) : undefined
        const group = row.group_id ? groupOf(row.group_id) : undefined
        const source = sourceOf(row.group_id, row.dm_id)
        let title = row.title
        let body = row.body
        const marker = NAMED_TITLE[row.kind]
        if (group && source && marker) title = title.replace(marker, (slot) => slot.replace(/「[^」]*」/, () => `「${group.name}」`))
        if (group && source && (row.kind === 'usage_paused' || row.kind === 'usage_reminder')) body = body.replace(/在「[^」]*」里/, () => `在「${group.name}」里`)
        if (row.kind === 'owner_brief' && source?.type === 'group' && row.task_id && group) {
          const brief = briefOf(row.task_id!)
          if (brief !== '') {
            title = `群「${group!.name}」的用途`
            body = brief
          }
        }
        return {
          id: row.id,
          kind: row.kind,
          title,
          body,
          taskId: row.task_id,
          scheduleId: row.schedule_id,
          dmId: row.dm_id,
          groupId: row.group_id,
          target: notificationTarget(row.target_type, row.target_id),
          agentName: actor ? (actor.display_name.trim() || actor.username) : agent.name,
          avatar: actor ? cardOf(db, actor).image : (pet?.portraitSmall ?? null),
          read: row.read_at !== null,
          createdAt: new Date(row.created_at).toISOString(),
        }
      }),
    }
  })

  app.post<{ Body: { ids?: unknown; scope?: unknown } }>('/api/notifications/read', async (request) => {
    const user = requireUser(request)
    const ids = Array.isArray(request.body?.ids) ? request.body.ids.filter((id): id is string => typeof id === 'string') : undefined
    const system = request.body?.scope === 'system'
    db.markNotificationsRead(user.id, ids, system)
    return { unread: db.unreadNotifications(user.id, system) }
  })

  // ---- web push -------------------------------------------------------

  app.get('/api/push', async (request) => {
    const user = requireUser(request)
    const subscribed = db.pushSubscriptions(user.id).length
    const webhook = webhookTargets(db.user(user.id)?.notify_webhook ?? null)
    const wechat = db.raw.prepare("SELECT 1 FROM wechat_links WHERE user_id = ? AND status = 'active'").get(user.id)
    return {
      publicKey: push.publicKey,
      subscribed,
      reachable: await push.reachable(),
      any: webhook.length > 0 || wechat !== undefined || subscribed > 0,
    }
  })

  app.post<{ Body: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } }>('/api/push', async (request) => {
    const user = requireUser(request)
    const endpoint = optionalString(request.body?.endpoint, 2_000)
    const p256dh = typeof request.body?.keys?.p256dh === 'string' ? request.body.keys.p256dh : ''
    const auth = typeof request.body?.keys?.auth === 'string' ? request.body.keys.auth : ''
    if (!endpoint || !/^https:\/\//.test(endpoint) || !p256dh || !auth) {
      throw new HttpError(400, 'invalid_input', 'endpoint and keys are required')
    }
    db.addPushSubscription({ id: randomUUID(), userId: user.id, endpoint, p256dh, auth })
    return { subscribed: db.pushSubscriptions(user.id).length }
  })

  app.delete<{ Body: { endpoint?: unknown } }>('/api/push', async (request) => {
    const user = requireUser(request)
    const endpoint = optionalString(request.body?.endpoint, 2_000)
    if (!endpoint) throw new HttpError(400, 'invalid_input', 'endpoint is required')
    db.removePushSubscription(user.id, endpoint)
    return { subscribed: db.pushSubscriptions(user.id).length }
  })

  // ---- templates ------------------------------------------------------

  const templateView = (row: TemplateRow | undefined) => {
    if (!row) return null
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      prompt: row.prompt,
      slot: row.slot,
      icon: row.icon,
      builtin: row.builtin === 1,
      public: row.public === 1,
      uses: row.uses,
      owner: row.owner_id,
      createdAt: new Date(row.created_at).toISOString(),
    }
  }

  app.get('/api/templates', async (request) => {
    const user = requireUser(request)
    return { templates: db.templatesFor(user.id).map((row) => templateView(row)) }
  })

  app.post<{ Body: { title?: unknown; description?: unknown; prompt?: unknown; slot?: unknown; icon?: unknown; public?: unknown } }>(
    '/api/templates',
    async (request, reply) => {
      const user = requireUser(request)
      const title = optionalString(request.body?.title, 80) ?? ''
      const prompt = optionalString(request.body?.prompt, MAX_PROMPT) ?? ''
      if (title === '' || prompt === '') throw new HttpError(400, 'invalid_input', 'title and prompt are required')
      const row = db.createTemplate({
        id: crypto.randomUUID(),
        ownerId: user.id,
        title,
        description: optionalString(request.body?.description, 200) ?? '',
        prompt,
        ...(optionalString(request.body?.slot, 80) ? { slot: optionalString(request.body.slot, 80)! } : {}),
        ...(optionalString(request.body?.icon, 40) ? { icon: optionalString(request.body.icon, 40)! } : {}),
        ...(typeof request.body?.public === 'boolean' ? { isPublic: request.body.public } : {}),
      })
      return reply.code(201).send({ template: templateView(row) })
    },
  )

  app.patch<{ Params: { id: string }; Body: { title?: unknown; description?: unknown; prompt?: unknown; slot?: unknown; public?: unknown } }>(
    '/api/templates/:id',
    async (request) => {
      const user = requireUser(request)
      const row = db.template(request.params.id)
      if (!row || (row.owner_id !== user.id && user.role !== 'admin')) throw new HttpError(404, 'not_found', 'template not found')
      db.updateTemplate(row.id, {
        ...(typeof request.body?.title === 'string' ? { title: request.body.title.slice(0, 80) } : {}),
        ...(typeof request.body?.description === 'string' ? { description: request.body.description.slice(0, 200) } : {}),
        ...(typeof request.body?.prompt === 'string' ? { prompt: request.body.prompt.slice(0, MAX_PROMPT) } : {}),
        ...(typeof request.body?.slot === 'string' || request.body?.slot === null ? { slot: request.body.slot } : {}),
        ...(typeof request.body?.public === 'boolean' ? { isPublic: request.body.public } : {}),
      })
      return { template: templateView(db.template(row.id)!) }
    },
  )

  app.delete<{ Params: { id: string } }>('/api/templates/:id', async (request) => {
    const user = requireUser(request)
    const row = db.template(request.params.id)
    if (!row || (row.owner_id !== user.id && user.role !== 'admin')) throw new HttpError(404, 'not_found', 'template not found')
    if (row.builtin === 1 && user.role !== 'admin') throw new HttpError(403, 'forbidden', 'only admins delete builtin templates')
    db.deleteTemplate(row.id)
    return { deleted: true }
  })

  app.post<{ Params: { id: string } }>('/api/templates/:id/use', async (request) => {
    requireUser(request)
    const row = db.template(request.params.id)
    if (!row) throw new HttpError(404, 'not_found', 'template not found')
    db.incrementTemplateUses(row.id)
    return { ok: true }
  })

  app.post<{ Params: { id: string }; Body: { title?: unknown; description?: unknown; public?: unknown } }>(
    '/api/tasks/:id/template',
    async (request, reply) => {
      const user = requireUser(request)
      const task = tasks.owned(request.params.id, user)
      const row = db.createTemplate({
        id: crypto.randomUUID(),
        ownerId: user.id,
        title: optionalString(request.body?.title, 80) ?? task.title.slice(0, 80),
        description: optionalString(request.body?.description, 200) ?? '',
        prompt: task.prompt,
        isPublic: request.body?.public === true,
      })
      return reply.code(201).send({ template: templateView(row) })
    },
  )

  app.get('/api/admin/templates', async (request) => {
    requireAdmin(request)
    return { templates: db.allTemplates().map((row) => templateView(row)) }
  })

  // ---- catalogue and config ------------------------------------------

  app.get('/api/tools', async () => ({ tools: TOOLS }))
  app.get('/api/config', async (request) => ({
    model: config.modelName,
    maxSteps: config.modelMaxSteps,
    execMode: await exec.probe(),
    maxToolMs: taskWallMs(config),
    publicOrigin: config.appPublicOrigin,
    voice: voice.capability(),
    // Only the office gets the fast lane; a public visitor never sees LAN names.
    ...(sourceOf(request) === 'office' && directReady()
      ? { direct: { app: `https://${config.directAppHost}`, preview: `https://${config.directPreviewHost}`, box: direct.box } }
      : {}),
  }))

  app.get('/api/direct/ping', async () => ({ box: direct.box, ok: true }))

  app.post<{ Body: { taskId?: unknown; file?: unknown } }>('/api/direct/ticket', async (request) => {
    // Tickets are minted from a cookie session only; never from a ticket.
    if (trustedEdge(request) && request.headers['x-zing-lane'] === 'direct') throw new HttpError(403, 'bad_scope', '签票据要带会话 cookie，走主站入口')
    const user = requireUser(request)
    const sessionId = user.id === 'ops' ? 'ops' : await auth.sessionId(request.headers)
    if (!sessionId) throw new HttpError(401, 'bad_ticket', '没有可绑定的会话')
    const taskId = optionalString(request.body?.taskId, 64) ?? ''
    // Without a task the ticket only covers staging uploads for this user.
    const task = taskId === '' ? undefined : tasks.canReadTask(taskId, user.id) ? db.task(taskId) : undefined
    if (taskId !== '' && !task) throw new HttpError(404, 'not_found', 'task not found')
    const scope = taskId === '' ? `user:${user.id}` : `task:${taskId}`
    const ticket = direct.ticket(user.id, sessionId, scope)
    const file = optionalString(request.body?.file, 300)
    return {
      ...ticket,
      app: `https://${config.directAppHost}`,
      preview: `https://${config.directPreviewHost}`,
      path: taskId === '' ? '/api/uploads' : `/api/tasks/${encodeURIComponent(taskId)}`,
      ...(file ? { file } : {}),
    }
  })


  // frpc calls this after a reconnect; also fired by the unit's ExecStartPost.
  app.post('/api/egress/refresh', async (request) => {
    // Only the box itself (frpc ExecStartPost); nginx always adds a source header.
    if (String(request.headers['x-zing-source'] ?? '') !== '' || !isLoopback(request.ip)) {
      throw new HttpError(403, 'cross_site', '只允许本机刷新')
    }
    if (config.publicEgressOverride === '' && publicEnabled) await refreshEgress()
    return { egressIp: egress.ip === '' ? 'unknown' : egress.ip, reason: egress.reason }
  })

  // ---- admin ----------------------------------------------------------

  app.get('/api/admin/users', async (request) => {
    requireAdmin(request)
    return {
      users: db.listUsers().map((row) => ({
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        role: row.role,
        systemKind: row.system_kind,
        disabled: row.disabled === 1,
        quota: quotaOf(row),
        anonymous: row.is_anonymous === 1,
        createdAt: new Date(row.created_at_iso ?? row.created_at).toISOString(),
      })),
    }
  })

  app.patch<{ Params: { id: string }; Body: { displayName?: unknown; role?: unknown; disabled?: unknown; quota?: unknown } }>(
    '/api/admin/users/:id',
    async (request) => {
      const admin = requireAdmin(request)
      const target = db.user(request.params.id)
      if (!target) throw new HttpError(404, 'not_found', 'user not found')
      if (target.id === admin.id && request.body?.disabled === true) throw new HttpError(400, 'invalid_input', 'cannot disable yourself')
      const quota = request.body?.quota === undefined ? undefined : quotaFrom(request.body.quota, quotaOf(target))
      const displayName = typeof request.body?.displayName === 'string' ? request.body.displayName.slice(0, 60) : undefined
      if (displayName !== undefined && displayName !== target.display_name) assertNameAllowed(displayName)
      db.updateUser(target.id, {
        ...(displayName === undefined ? {} : { displayName }),
        ...(request.body?.role === 'admin' || request.body?.role === 'member' ? { role: request.body.role } : {}),
        ...(typeof request.body?.disabled === 'boolean' ? { disabled: request.body.disabled } : {}),
        ...(quota ? { quota } : {}),
      })
      if (request.body?.disabled === true) {
        db.deleteUserSessions(target.id)
        closeStreams(target.id)
        db.pauseSchedulesFor(target.id)
        await cobuild.onBan(target.id)
      } else if (request.body?.disabled === false && target.disabled === 1) {
        for (const row of db.resumeSchedulesFor(target.id)) {
          db.updateSchedule(row.id, { status: 'active', nextRunAt: nextRunFor(row.cron, row.timezone, Date.now()) })
        }
        scheduler.wake()
        }
      return { ok: true }
    },
  )

  app.post<{ Params: { id: string }; Body: { password?: unknown } }>('/api/admin/users/:id/password', async (request) => {
    requireAdmin(request)
    const target = db.user(request.params.id)
    if (!target) throw new HttpError(404, 'not_found', 'user not found')
    const given = typeof request.body?.password === 'string' && request.body.password.length >= 8 ? request.body.password : undefined
    const password = given ?? auth.resetPassword(target.id)
    if (given) auth.setPassword(target.id, given)
    return { initialPassword: password }
  })

  // One-time link for the admin to hand over; the password itself never leaves
  // the browser that opens it.
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/reset-link', async (request) => {
    requireAdmin(request)
    const target = db.user(request.params.id)
    if (!target) throw new HttpError(404, 'not_found', 'user not found')
    db.clearResetTokens(target.id)
    const token = randomBytes(24).toString('base64url')
    db.createResetToken(token, target.id, Date.now() + 3_600_000)
    return { resetUrl: `/login/forgot/${token}`, expiresIn: 3600 }
  })

  app.patch<{ Params: { id: string }; Body: { quota?: unknown } }>('/api/admin/users/:id/quota', async (request) => {
    requireAdmin(request)
    const target = db.user(request.params.id)
    if (!target) throw new HttpError(404, 'not_found', 'user not found')
    const quota = quotaFrom(request.body?.quota, quotaOf(target))
    db.updateUser(target.id, { quota })
    return { quota }
  })

  app.get('/api/admin/overview', async (request) => {
    requireAdmin(request)
    const overview = tasks.adminOverview() as Record<string, unknown>
    const fs = await statfs(path.resolve(config.storageRoot)).catch(() => undefined)
    const disk = fs
      ? { totalBytes: fs.blocks * fs.bsize, usedBytes: (fs.blocks - fs.bfree) * fs.bsize }
      : null
    const stats = exec.mode === 'sandboxd' ? await exec.stats<{ pool?: unknown }>().catch(() => null) : null
    return {
      ...overview,
      disk,
      ...(stats?.pool ? { pool: stats.pool } : {}),
      egress: { ip: egress.ip === '' ? null : egress.ip, at: egress.at === 0 ? null : new Date(egress.at).toISOString(), reason: egress.reason },
      public: publicStatus(config),
      direct: { ready: directReady(), certOk: direct.state.certOk, reason: direct.state.reason, checkedAt: direct.state.checkedAt, dns: readLanDnsState(dnsStatusFile) },
    }
  })

  app.get('/api/admin/cache', async (request) => {
    requireAdmin(request)
    const since = Date.now() - 24 * 60 * 60_000
    const phases = db.cacheStats(since)
    const view = (phase: string): { input: number; cached: number; hit: number } => {
      const row = phases.find((item) => item.phase === phase)
      const input = row?.input ?? 0
      return { input, cached: row?.cached ?? 0, hit: input === 0 ? 0 : Number(((row!.cached / input) * 100).toFixed(1)) }
    }
    return { since: new Date(since).toISOString(), first: view('first'), follow: view('follow'), turn: view('turn') }
  })

  app.get('/api/admin/staging', async (request) => {
    requireAdmin(request)
    const root = path.join(config.storageRoot, 'staging')
    const entries: { path: string; size: number; mtime: string }[] = []
    try {
    const users = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    for (const user of users) {
      const tokens = readdirSync(path.join(root, user.name), { withFileTypes: true })
      for (const token of tokens) {
        for (const file of readdirSync(path.join(root, user.name, token.name), { withFileTypes: true })) {
          if (!file.isFile()) continue
          const full = path.join(root, user.name, token.name, file.name)
          const info = await stat(full)
          entries.push({ path: path.relative(root, full), size: info.size, mtime: new Date(info.mtimeMs).toISOString() })
        }
      }
    }
    } catch {
      // A missing staging directory is an empty one.
    }
    entries.sort((left, right) => right.mtime.localeCompare(left.mtime))
    return { entries: entries.slice(0, 500), total: entries.length }
  })

  app.get<{ Querystring: { limit?: string } }>('/api/admin/tasks', async (request) => {
    requireAdmin(request)
    return { tasks: tasks.adminTasks(clampInt(request.query.limit, 100, 500)) }
  })

  app.get('/api/admin/sandboxes', async (request) => {
    requireAdmin(request)
    if (await exec.probe() !== 'sandboxd') return { sandboxes: [], exec: { mode: exec.mode } }
    const stats = await exec.stats<object>().catch(() => ({ sandboxes: [] }))
    return { ...stats, exec: { mode: exec.mode } }
  })

  app.post<{ Params: { sandboxId: string }; Body: { cpu?: unknown; memoryMb?: unknown } }>(
    '/api/admin/sandboxes/:sandboxId/resize',
    async (request) => {
      requireAdmin(request)
      if (await exec.probe() !== 'sandboxd') throw new HttpError(503, 'sandbox_unavailable', 'sandboxd is down')
      const stats = await exec.stats<{ sandboxes: { sandboxId: string; taskId: string; userId: string }[] }>()
      const row = stats.sandboxes.find((item) => item.sandboxId === request.params.sandboxId)
      if (!row) throw new HttpError(404, 'not_found', 'sandbox not found')
      const cpu = Number(request.body?.cpu)
      const memoryMb = Number(request.body?.memoryMb)
      if (!Number.isFinite(cpu) || cpu < 1 || cpu > 64) throw new HttpError(400, 'invalid_input', 'cpu must be 1-64')
      if (!Number.isFinite(memoryMb) || memoryMb < 256) throw new HttpError(400, 'invalid_input', 'memoryMb must be >= 256')
      return exec.resize(row.taskId, row.userId, Math.floor(cpu), Math.floor(memoryMb))
    },
  )



  const cacheDir = officeCacheDir
  const pdfVisionCacheDir = path.join(storage.root, '.cache', 'pdf-vision')
  const heicCacheDir = path.join(storage.root, '.cache', 'heic')

  await app.register(storageRoutes, {
    storage,
    db,
    uploadDailyBytes: config.uploadDailyBytes,
    wakeSweep: () => leftoverSweep.in(6 * 60 * 60_000),
    shareSecret: config.sessionSecret,
    officeUrl: config.officeUrl,
    resolveUserId: (request) => currentUser(request)?.id ?? null,
    isAdmin: (request) => currentUser(request)?.role === 'admin',
    ownerOf: async (taskId) => db.task(taskId)?.user_id ?? null,
    canReadTask: (taskId, userId) => tasks.canReadTask(taskId, userId),
    canWriteTask: (taskId, userId) => tasks.canWriteTask(taskId, userId),
    deliverableById: (id) => {
      const row = db.deliverable(id)
      return row ? { taskId: row.task_id, file: row.path, name: row.name, mime: row.mime } : null
    },
    isShared: (taskId) => db.hasValidShare(taskId),
    shareTask: (token) => db.validShareByToken(token)?.task_id ?? null,
    quotaFor: async (userId) => {
      const row = db.user(userId)
      return row ? quotaOf(row).maxStorageBytes : config.storageDefaultQuotaBytes
    },
    listUsers: async () => db.listUsers().map((row) => ({ id: row.id })),
    publishFileChanged: (change) => {
      void tasks.emit(change.taskId, 'file.changed', {
        taskId: change.taskId,
        path: change.path,
        action: change.action,
        ...(change.from ? { from: change.from } : {}),
      })
    },
    convertImage: (file) => heicPreview(file, heicCacheDir),
    cacheDir,
    prefix: '/api',
  })

  await app.register(cobuildModelRoutes, {
    prefix: '/api',
    official: officialModels,
    models,
    resolveUser: (request) => currentUser(request),
  })

  await app.register(activityRoutes, {
    prefix: '/api',
    activities,
    resolveUser: (request) => currentUser(request),
    analytics,
  })

  await app.register(blindRoutes, {
    prefix: '/api',
    mint,
    resolveUser: (request) => currentUser(request),
    analytics,
  })

  await app.register(bountyRoutes, {
    prefix: '/api',
    mint,
    tasks,
    dataDir: config.dataDir,
    artifactsDir: config.artifactsDir,
    preview,
    officeUrl: config.officeUrl,
    config,
    mintMediaDir: config.mintMediaDir,
    resolveUser: (request) => currentUser(request),
    analytics,
  })

  await app.register(mintRoutes, {
    prefix: '/api',
    mint,
    defaults,
    activities,
    resolveUser: (request) => currentUser(request),
    analytics,
    notify: () => genQueue.notify(),
  })

  const sessionOf = async (request: FastifyRequest): Promise<string | null> =>
    currentUser(request)?.id === 'ops' || viaTicket.has(request) ? null : auth.sessionId(request.headers)
  const trackStream = (userId: string, sessionId: string | null, close: () => void, evict: () => void, restart?: (done: () => void) => void): (() => void) =>
    registerStream(userId, sessionId, close, evict, restart)
  await app.register(cobuildRoutes, {
    prefix: '/api',
    cobuild,
    generation: userEvents.generation,
    sessionOf,
    track: trackStream,
    resolveUser: (request) => currentUser(request),
  })

  await app.register(genRoutes, {
    prefix: '/api',
    db,
    scheduler: genQueue,
    media,
    resolveUser: (request) => currentUser(request),
    sessionOf,
    track: trackStream,
  })

  await app.register(adminAuditRoutes, {
    prefix: '/api',
    db,
    resolveUser: (request) => currentUser(request),
  })

  await app.register(orderEventRoutes, {
    prefix: '/api',
    db,
    scheduler: genQueue,
    resolveUser: (request) => currentUser(request),
    sessionOf,
    track: trackStream,
  })

  await app.register(mintReadRoutes, {
    prefix: '/api',
    mint,
    activities,
    defaults,
    media,
    resolveUser: (request) => currentUser(request),
    analytics,
  })

  await app.register(pageRoutes, {
    prefix: '/api',
    db,
    log,
    preview,
    artifactsDir: config.artifactsDir,
    config,
    streams: pageStreams,
    resolveUser: (request) => currentUser(request),
  })

  await app.register(modelRoutes, {
    prefix: '/api',
    models,
    store: modelStore,
    resolveUser: (request) => currentUser(request),
  })

  await app.register(speechStyleRoutes, { prefix: '/api', styles: speechStyles, store: connectorStore, resolveUser: (request) => currentUser(request) })

  await app.register(connectorRoutes, {
    prefix: '/api',
    connectors,
    store: connectorStore,
    styles: speechStyles,
    resolveUser: (request) => currentUser(request),
    analytics,
    db,
    tasks,
    onboardingFinished: () => heartbeat.wake(),
  })

  await app.register(connectRoutes, {
    prefix: '/api/connect',
    apiConfig: config,
    connectors,
    store: connectorStore,
    paths,
    db,
    models,
    wechat,
    analytics,
    resolveUser: (request) => currentUser(request),
  })

  await app.register(trackRoutes, {
    prefix: '/api',
    analytics,
    resolveUser: (request) => currentUser(request),
  })
  await app.register(analyticsAdminRoutes, {
    prefix: '/api',
    analytics,
    experiments,
    tasks,
    resolveUser: (request) => currentUser(request),
  })

  await app.register(onboardingRoutes, {
    prefix: '/api',
    db,
    analytics,
    tasks,
    heartbeat,
    resolveUser: (request) => currentUser(request),
  })
  await app.register(displayRuleRoutes, {
    prefix: '/api',
    db,
    connectors,
    resolveUser: (request) => currentUser(request),
  })
  await app.register(wechatRoutes, {
    prefix: '/api',
    wechat,
    resolveUser: (request) => currentUser(request),
  })
  await app.register(channelRoutes, {
    prefix: '/api',
    channels,
    resolveUser: (request) => currentUser(request),
  })
  await app.register(voiceRoutes, {
    prefix: '/api',
    voice,
    resolveUser: (request) => currentUser(request),
  })
  await app.register(quotaRoutes, { db, quota, auth })
  await app.register(projectRoutes, {
    prefix: '/api',
    db,
    storage,
    tasks,
    resolveUser: (request) => currentUser(request),
    quotaFor: async (userId) => {
      const row = db.user(userId)
      return row ? quotaOf(row).maxStorageBytes : config.storageDefaultQuotaBytes
    },
  })
  await app.register(pageCapabilityRoutes, {
    prefix: '/api',
    db,
    config,
    preview,
    models,
    quota,
    usage,
    streams: pageStreams,
    resolveUser: (request) => currentUser(request),
  })
  await app.register(friendRoutes, {
    prefix: '/api',
    friends,
    dms,
    resolveUser: (request) => currentUser(request),
  })
  await app.register(groupRoutes, {
    prefix: '/api',
    groups,
    auth,
    resolveUser: (request) => currentUser(request),
    changed: (groupId) => {
      const group = db.groupById(groupId)
      if (!group) return
      for (const member of db.groupMembers(groupId, true)) {
        emitUser(member.user_id, 'groups', {})
        emitUser(member.user_id, 'group', { groupId })
      }
      const code = db.raw.prepare('SELECT code FROM group_codes WHERE group_id = ? AND expires_at > ?').get(groupId, Date.now()) as { code: string } | undefined
      if (code) for (const waiter of db.faceWaiters(code.code)) emitUser(waiter.user_id, 'face', { code: code.code })
    },
    faceChanged: (code) => {
      for (const waiter of db.faceWaiters(code)) emitUser(waiter.user_id, 'face', { code })
    },
  })
  const cacheSweeps = new Set<Promise<unknown>>()
  const sweepCache = (): void => {
    for (const dir of [cacheDir, pdfVisionCacheDir, heicCacheDir]) {
      const sweeping = sweepPreviewCache(dir, {
        onPlan: (plan) => app.log.info({ dir, ...plan }, 'preview cache cleanup'),
      }).catch((error) => app.log.warn({ error, dir }, 'preview cache cleanup failed'))
      cacheSweeps.add(sweeping)
      void sweeping.finally(() => cacheSweeps.delete(sweeping))
    }
  }
  const anyFile = (dir: string): boolean => {
    try {
      return readdirSync(dir).length > 0
    } catch {
      return false
    }
  }
  const cacheSweep = new DueTimer(() => {
    sweepCache()
    armCache()
  })
  const armCache = (): void => {
    if (!db.open) return
    if ([cacheDir, pdfVisionCacheDir, heicCacheDir].some(anyFile)) cacheSweep.in(6 * 60 * 60_000)
    else cacheSweep.cancel()
  }
  cacheSweep.in(0)
  // Guests expire 30 days after their last session dies.
  let purgePending: Promise<unknown> | undefined
  const purgeGuests = (): void => {
    purgePending = auth
      .purgeStaleGuests()
      .then((count) => {
        if (count > 0) app.log.info({ count }, 'purged stale guests')
        armGuests()
      })
      .catch((error) => {
        app.log.warn({ error }, 'guest purge failed')
        armGuests()
      })
  }
  const armGuests = (): void => {
    if (!db.open) return
    const guests = db.raw.prepare('SELECT 1 FROM users WHERE is_anonymous = 1 LIMIT 1').get()
    if (guests) guestSweep.in(6 * 60 * 60_000)
    else guestSweep.cancel()
  }
  const guestSweep = new DueTimer(purgeGuests)
  purgeGuests()
  const leftoverSweep = new DueTimer(async () => {
    const count = await sweepGenLeftovers(db.raw, config.storageRoot).catch((error: unknown) => {
      app.log.warn({ error }, 'leftover sweep failed')
      return 0
    })
    if (count > 0) app.log.info({ count }, 'swept leftover generation files')
    const tus = await sweepTus(config.storageRoot).catch(() => 0)
    const parts = await sweepParts(config.storageRoot).catch(() => 0)
    if (tus + parts > 0) app.log.info({ tus, parts }, 'swept upload temp files')
    // Files younger than the retention window still need a later pass.
    if (db.open) await cleanupBounties(db, path.join(config.dataDir, 'bounties'), Date.now(), preview).catch((error) => app.log.warn({ error }, 'bounty cleanup failed'))
    const bountyPlan = db.open ? nextBountyWake(db) : { sweepAt: null, cleanupAt: null }
    if (bountyPlan.cleanupAt !== null) leftoverSweep.at(Math.max(bountyPlan.cleanupAt, Date.now() + 1000))
    const left = db.open && db.raw.prepare('SELECT 1 FROM gen_files LIMIT 1').get() !== undefined
    let staging = false
    try {
      staging = readdirSync(path.join(config.storageRoot, 'staging')).length > 0
    } catch {
      // The staging directory may not exist yet.
    }
    if (left || staging || (await hasUploadTemps(config.storageRoot))) leftoverSweep.in(6 * 60 * 60_000)
  })
  leftoverSweep.in(0)
  const mintSweep = new DueTimer(() => {
    if (mint.sweep() > 0) genQueue.notify()
    armMint()
  })
  const armMint = (): void => {
    if (!db.open) return
    const active =
      db.raw.prepare("SELECT 1 FROM mint_orders WHERE status IN ('drafting', 'queued', 'generating') LIMIT 1").get() ??
      db.raw.prepare("SELECT 1 FROM mint_attempts WHERE state IN ('running', 'assembling') LIMIT 1").get() ??
      db.raw.prepare("SELECT 1 FROM gen_jobs WHERE state IN ('queued', 'dispatched', 'running') LIMIT 1").get()
    const plan = nextBountyWake(db)
    if (plan.sweepAt !== null) mintSweep.at(Math.max(plan.sweepAt, Date.now() + 1000))
    if (plan.cleanupAt !== null) leftoverSweep.at(Math.max(plan.cleanupAt, Date.now() + 1000))
    if (active || plan.sweepAt !== null) {
      mintSweep.in(5 * 60_000)
      leftoverSweep.in(6 * 60 * 60_000)
    } else mintSweep.cancel()
  }
  const sweepPreviews = (): void => {
    void preview.sweep().catch((error) => app.log.warn({ error }, 'preview sweep failed'))
  }
  const previewSweep = new DueTimer(() => {
    sweepPreviews()
    armPreviews()
  })
  const armPreviews = (): void => {
    if (!db.open) return
    try {
      const raw = readFileSync(config.previewMapPath, 'utf8')
      if (raw.trim() !== '{}' && raw.trim() !== '') previewSweep.in(6 * 60 * 60_000)
      else previewSweep.cancel()
    } catch {
      previewSweep.cancel()
    }
  }
  armPreviews()
  armMint()
  app.addHook('onClose', async () => {
    // Stop every source of new work before waiting; the database closes last.
    heartbeat.stop()
    adminTick.cancel()
    sessionPrune.cancel()
    cacheSweep.cancel()
    guestSweep.cancel()
    mintSweep.cancel()
    previewSweep.cancel()
    leftoverSweep.cancel()
    genQueue.stop()
    imageGen.stop()
    await checks.drain()
    await scheduler.stopAndDrain()
    await wechat.stop()
    await channels.stop()
    await genQueue.drain(5_000)
    await Promise.all([
      adminTick.settle(),
      sessionPrune.settle(),
      cacheSweep.settle(),
      guestSweep.settle(),
      mintSweep.settle(),
      previewSweep.settle(),
      leftoverSweep.settle(),
    ])
    await preview.sweep().catch(() => undefined)
    // Journal and task writes share one cutoff instead of adding two waits.
    agentState.stop()
    const writeDeadline = Date.now() + 3_000
    const background = [...cacheSweeps, ...(purgePending ? [purgePending] : [])]
    if (background.length > 0) {
      const wait = Promise.withResolvers<void>()
      const timer = setTimeout(wait.resolve, Math.max(0, writeDeadline - Date.now()))
      await Promise.race([Promise.allSettled(background), wait.promise])
      clearTimeout(timer)
    }
    const unfinished = await tasks.shutdown(writeDeadline)
    notifier.flush()
    await tasks.settleMemoryWork(Math.max(200, writeDeadline - Date.now()))
    await log.settle(writeDeadline)
    await deliveryWorker?.settle()
    if (unfinished > 0) app.log.warn({ unfinished }, 'shutdown timed out with pending events')
    await checks.drain()
    connectors.stop()
    connectors.index.close()
    await connectorRuntime.closeAll().catch(() => undefined)
    analytics.flush()
    app.server.closeAllConnections()
    db.close()
  })

  await registerCards(app, cards, requireUser, db)

  return { app, announceRestart, db, cards, tasks, config, scheduler, genScheduler: genQueue, imagePool, notifier, push, exec, preview, mint, activities, media, defaults, connectors, connectorStore, models, modelStore, cobuild, suggestFollowUps: followUps.service, merger, votes, reports, checks, officialModels, direct, heartbeat, agentState, agentActivity, steps: agentSteps, usage, context, quota, auth, log, analytics, experiments, wechat, speech: speechStyles, deliveryWorker: deliveryWorker!, outbound, outboundStore, userEvents, pageStreams, channels, siteCall }
}


