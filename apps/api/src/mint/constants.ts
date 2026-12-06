/**
 * Draft knobs from the plan. All in one place so the numbers are reviewable and
 * a later server config can replace them without hunting through handlers.
 */
/** Platform catalog: starter cats are free picks, every other roster entry is sold. */
export const STARTER_CHARACTERS = ['calico', 'cat-white', 'cat'] as const
/** Shop copies per official item when the roster entry does not set `edition`. */
export const PLATFORM_EDITION = 10
/** Placeholder price per official item until the owner settles one; a roster `price` wins. */
export const PLATFORM_PRICE = 10

export const EDITION_SIZE = 10
export const MINT_HOLD_CHARACTER = 20
export const MINT_HOLD_TRANSFORM = 10
/** Free generations per order; every later one burns MINT_EXTRA_CREDITS. */
export const FREE_ATTEMPTS = 3
export const MINT_EXTRA_CREDITS = 1
export const MONTHLY_GRANT = 30
export const DAILY_ORDER_LIMIT = 10
export const ORDER_TTL_MS = 7 * 86_400_000
/** Draft: how long an accepted or open bounty waits before it is refunded. */
export const BOUNTY_TTL_MS = 7 * 86_400_000
/** Draft: 10% of a rights sale, rounded up, never below 1 point. */
export const TRANSFER_FEE_RATE = 0.1
export const TRANSFER_FEE_MIN = 1
export const MAX_TITLE = 120
export const MAX_REQUEST_BYTES = 16 * 1024
export const MAX_ACTION_NAME = 80
export const MAX_ACTION_MOTION = 300

export interface MintAction {
  name: string
  durationSec: number
  /** English body motion; never the user's raw sentence. */
  motion?: string
}

/**
 * Output audits run with reasoning on: measured 2.2–9.7k reasoning tokens for
 * one contact sheet, and a 12k cap still produced empty replies. 24k leaves
 * more than twice the worst run.
 */
export const AUDIT_MAX_TOKENS = 24_000
/** Audit tries per clip before the draft is reported as not audited. */
export const AUDIT_TRIES = 3
export const AUDIT_RETRY_MS = 800

/**
 * Collation and generation planning also run with reasoning on; a long brief
 * measured 570 reasoning tokens, but the tool JSON is large and the old 2k cap
 * cut real answers. 24k is above the 16k model default and leaves wide room.
 */
export const AGENT_MAX_TOKENS = 24_000

/**
 * Signature and transform actions are whole seconds in this range: long enough
 * for the motion to fill the clip, short enough to stay under the render cap.
 */
export const MIN_ACTION_SEC = 3
export const MAX_ACTION_SEC = 8

/**
 * Draft platform (generation) fee per action, by whole seconds after rounding
 * up. The table still prices older manifests up to ten seconds.
 */
const ACTION_FEE_TABLE: { maxSec: number; fee: number }[] = [
  { maxSec: 3, fee: 1 },
  { maxSec: 6, fee: 2 },
  { maxSec: 10, fee: 3 },
]

/** Tax tiers by duration; the same slots apply to every resource kind. */
export const TAX_SLOTS = [4, 6, 8] as const
export const TAX_DEFAULT = [1, 2, 3] as const
/** Initial rows; kind-specific edits start from the same table. */
export const DEFAULT_TAXES: { kind: 'character' | 'transform'; slot: number; amount: number }[] = [
  ...TAX_SLOTS.map((slot, index) => ({ kind: 'character' as const, slot, amount: TAX_DEFAULT[index]! })),
  ...TAX_SLOTS.map((slot, index) => ({ kind: 'transform' as const, slot, amount: TAX_DEFAULT[index]! })),
]

/** `null` means the action is too long. Input is rounded up to whole points. */
export function actionFee(durationSec: number): number | null {
  const seconds = Math.ceil(durationSec)
  if (seconds < 1) return 1
  return ACTION_FEE_TABLE.find((step) => seconds <= step.maxSec)?.fee ?? null
}

/** Characters cost one point; transforms cost one point per action fee. */
export function platformFee(kind: 'character' | 'transform', actions: MintAction[]): number {
  if (kind === 'character') return 1
  return actions.reduce((sum, action) => sum + (actionFee(action.durationSec) ?? 3), 0)
}

export function transferFee(price: number): number {
  return Math.max(TRANSFER_FEE_MIN, Math.ceil(price * TRANSFER_FEE_RATE))
}

/** Validates and trims `manifest.actions`; returns a reason for a bad entry. */
export function normalizeActions(raw: unknown): { actions: MintAction[]; error?: string } {
  if (!Array.isArray(raw)) return { actions: [], error: 'actions 要是数组' }
  if (raw.length !== 1) return { actions: [], error: '变身恰好一个动作（一瓶药水就是一段片子）' }
  const actions: MintAction[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') return { actions: [], error: '每个动作要写成 {name, durationSec}' }
    const entry = item as Record<string, unknown>
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (name === '' || name.length > MAX_ACTION_NAME) return { actions: [], error: `动作名 1–${MAX_ACTION_NAME} 字` }
    const duration = typeof entry.durationSec === 'number' ? entry.durationSec : NaN
    if (!Number.isInteger(duration) || duration < MIN_ACTION_SEC || duration > MAX_ACTION_SEC) {
      return { actions: [], error: `动作时长要是 ${MIN_ACTION_SEC}–${MAX_ACTION_SEC} 秒的整数` }
    }
    actions.push({ name, durationSec: duration, ...(typeof entry.motion === 'string' && entry.motion.trim() !== '' ? { motion: entry.motion.trim().slice(0, MAX_ACTION_MOTION) } : {}) })
  }
  return { actions }
}

/**
 * The three base states a minted character gets. The idle clip comes with the
 * draft; working and signature are queued by the platform after confirmation.
 * The signature motion is proposed by the agent and confirmed in the summary.
 */
export const CHARACTER_STATES = [
  { key: 'idle', label: '待机', durationSec: 4, motion: 'The character gently rocks forward and back a tiny bit, three slow soft rocks.' },
  { key: 'working', label: '干活', durationSec: 4, motion: 'The character bounces gently in place, six small low bounces in a steady rhythm, squashing softly when it lands.' },
] as const

export type CharacterStateKey = 'idle' | 'working' | 'signature'

/** Agent state events to one of the three clips. Unknown events fall back to idle. */
export const EVENT_STATES: Record<string, CharacterStateKey> = {
  idle: 'idle',
  listening: 'idle',
  sleeping: 'idle',
  blink: 'idle',
  working: 'working',
  thinking: 'working',
  waiting: 'working',
  speaking: 'signature',
  happy: 'signature',
  celebrate: 'signature',
  signature: 'signature',
}

/**
 * The one place an event becomes a clip. Rules come from display_rules; the
 * fallback keeps an old database usable while its seed rules load.
 */
export function resolveClip(rules: { trigger_key: string; clip: string }[], event: string): string {
  return rules.find((rule) => rule.trigger_key === event)?.clip ?? EVENT_STATES[event] ?? 'idle'
}

/** Multi-angle sheet from the portrait; display only, never a video reference. */
export const TURNAROUND_PROMPT =
  [
    'Edit <Picture 1>: a character turnaround sheet of the same soft plush character head from <Picture 1>, shown four times in a two by two grid, all four the same size, evenly spaced with plenty of room around each: top left the front view, top right a three-quarter view turned to its left, bottom left a three-quarter view turned to its right, bottom right the back view.',
    'Every view has exactly the same fur colours, the same ears and the same headwear or accessory as <Picture 1>; anything worn on the head stays on the head in all four views, drawn the same way. All four views are the same round plush ball head and the outline stays round at every angle: only the ears, the headwear and the tail at the back break it.',
    'The back view shows the smooth round dome of fur at the back of the head, the backs of the two ears and the back of any headwear. Where the face is visible it is exactly as in <Picture 1>: the two black felt blocks with a stepped top edge sit at the same place on a flat plush face, and from below the eyes to the bottom edge of the head is the same smooth fur. Both three-quarter views keep the same flat plush face on the round ball, with the far eye partly visible and whole, and the facial markings stay printed flat on the fur in the plane of the face.',
    'Each view is one round plush head resting on the ground with a soft contact shadow, the same head as the others apart from the turned angle. Exactly the same plain background as <Picture 1>, soft studio lighting.',
  ].join(' ')
