/**
 * Names that would pass for the platform itself. Compared after `normalize`,
 * so width, case, spacing, punctuation, lookalike letters and traditional
 * characters cannot slip through.
 *
 * `CONTAINS` blocks the word anywhere in the name; `EXACT` only when it is the
 * whole name, so 「群主小明」 and 「小管家」 stay available.
 */
const CONTAINS = [
  '管理员',
  '管理',
  '超管',
  '系统',
  '官方',
  '客服',
  '运营',
  '审核',
  '平台',
  '噜噜官方',
  'admin',
  'administrator',
  'root',
  'system',
  'official',
  'support',
  'moderator',
  'staff',
]

const EXACT = ['噜噜', 'lulu', '群主', '通知', '安全中心']

export const RESERVED_NAME_HINT = '这个名字容易被当成官方，换一个吧'

export const USERNAME_RULE = '3–40 位小写字母、数字、点、下划线或短横线，字母或数字开头'
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,39}$/

/** Null when the name is usable, otherwise the one sentence the form shows. */
export function usernameError(raw: string): string | null {
  return USERNAME_PATTERN.test(raw) ? null : USERNAME_RULE
}

const TRADITIONAL: Record<string, string> = {
  員: '员',
  統: '统',
  運: '运',
  營: '营',
  審: '审',
  臺: '台',
  嚕: '噜',
  會: '会',
  專: '专',
  業: '业',
}

/** Cyrillic and Greek letters that look like Latin ones. */
const LOOKALIKE: Record<string, string> = {
  а: 'a',
  в: 'b',
  е: 'e',
  к: 'k',
  м: 'm',
  н: 'h',
  о: 'o',
  р: 'p',
  с: 'c',
  т: 't',
  у: 'y',
  х: 'x',
  і: 'i',
  ј: 'j',
  ѕ: 's',
  α: 'a',
  β: 'b',
  ε: 'e',
  ο: 'o',
  ρ: 'p',
  τ: 't',
  κ: 'k',
  μ: 'm',
  // Digits and letters that are told apart badly: 0/o, 1/l/i.
  0: 'o',
  1: 'i',
  l: 'i',
}

/** Width, case, accents, lookalikes, punctuation, emoji and marks all fold away. */
const normalize = (raw: string): string => {
  let text = raw.normalize('NFKC').toLowerCase()
  text = text.replace(/[\u0300-\u036f]/g, '')
  text = [...text].map((char) => TRADITIONAL[char] ?? LOOKALIKE[char] ?? char).join('')
  return text.replace(/[^\p{L}\p{N}]/gu, '')
}

const EXACT_KEYS = EXACT.map(normalize)
const CONTAINS_KEYS = CONTAINS.map(normalize)

/** Whether a name a user is about to use would read as the platform. */
export function isReservedName(raw: string): boolean {
  const value = normalize(raw)
  return EXACT_KEYS.includes(value) || CONTAINS_KEYS.some((word) => value.includes(word))
}
