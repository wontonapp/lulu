/**
 * The model names a code and a severity; the fixed sentence per code is what
 * users read, and the model's detail stays in the folded log.
 */
export interface AuditFinding {
  code: string
  severity: string
  detail: string
}

export interface AuditReport {
  code: AuditCode
  level: AuditLevel
  /** One plain sentence, already prefixed with the cell when known. */
  text: string
  raw: string
  cell?: number
  angle?: string
}

export type AuditLevel = 'block' | 'warn'

/** Every finding the audits can name, so no sentence has to be guessed. */
export const AUDIT_CODES = [
  'mouth',
  'crop',
  'eyes',
  'limbs',
  'tail',
  'nose',
  'extra',
  'missing',
  'glitch',
  'text',
  'color',
  'consistency',
  'background',
  'other',
] as const

export type AuditCode = (typeof AUDIT_CODES)[number]

/** Codes a sentence-only caller (or a model that dropped the code) maps to. */
const LEGACY: { code: AuditCode; pattern: RegExp }[] = [
  { code: 'mouth', pattern: /[嘴牙齿]|mouth|张嘴|裂口/i },
  { code: 'crop', pattern: /出画|跑出画面|裁出|切出|不在画面/ },
  { code: 'eyes', pattern: /眼睛|台阶眼|圆眼|玻璃眼/ },
  { code: 'limbs', pattern: /四肢|爪子|手指|手臂|胳膊|身体|躯干/ },
  { code: 'tail', pattern: /尾巴|\btail\b/i },
  { code: 'nose', pattern: /鼻子|\bnose\b|snout/i },
  { code: 'extra', pattern: /多出|冒出|长出|多了一|重影|重像/ },
  { code: 'missing', pattern: /缺格|少一格|缺了一格|少了.{0,3}格/ },
  { code: 'glitch', pattern: /拉丝|撕裂|扫描线|错位|跳变|故障/ },
  { code: 'text', pattern: /木牌|木挂牌|吊牌|牌子|牌面|字母|文字|水印|边框|logo/i },
  { code: 'color', pattern: /颜色.{0,6}(整体|全变|变了|不对)|配色.{0,6}(错|乱|不符|不一致)/ },
  { code: 'consistency', pattern: /不一致|不符|不同|差异|和定妆图.{0,6}(差|不像)/ },
  { code: 'background', pattern: /杂点|噪点|小绿点|红边|轻微|略偏|略深|略浅|偏色/ },
]

const LEVEL_TEXT: Record<AuditCode, string> = {
  mouth: '长出了嘴',
  eyes: '眼睛不是台阶眼',
  limbs: '多出了身体或爪子',
  extra: '多出了东西',
  crop: '角色被裁出画面',
  missing: '少了一格',
  glitch: '画面有横向拉丝或撕裂',
  text: '背景里出现了文字或木牌',
  color: '颜色和定妆图不一致',
  tail: '尾巴和定妆图不一致',
  nose: '鼻子和定妆图不一致',
  consistency: '和定妆图的细节不一致',
  background: '背景有杂点',
  other: '画面没通过审核',
}

/** Where the finding is, when the detail named a cell or an angle. */
function placeOf(raw: string): { cell?: number; angle?: string } {
  const cell = /第\s*(\d+)\s*格/.exec(raw)?.[1]
  const angle = /(正面|侧面|背面|3\s*[/／]\s*4|四分之三)/.exec(raw)?.[0]?.replace(/\s+/g, '')
  return { ...(cell === undefined ? {} : { cell: Number(cell) }), ...(angle === undefined ? {} : { angle }) }
}

/** A sentence that predates structured codes: recover its code as a fallback. */
export function findingOf(detail: string): AuditFinding {
  return { code: LEGACY.find((entry) => entry.pattern.test(detail))?.code ?? 'other', severity: '', detail }
}

/** One finding becomes a report. User designs may carry a body, mouth, nose and tail. */
export function toReport(finding: AuditFinding, hasTail: boolean, hasNose = false, allowBody = false): AuditReport {
  const known = (AUDIT_CODES as readonly string[]).includes(finding.code)
  const code = (known ? finding.code : 'other') as AuditCode
  const fallback: AuditLevel = code === 'consistency' || code === 'background' ? 'warn' : 'block'
  const severity = finding.severity === 'warn' || finding.severity === 'block' ? finding.severity : fallback
  const level: AuditLevel = allowBody && (code === 'mouth' || code === 'limbs' || code === 'tail' || code === 'nose')
    ? 'warn'
    : code === 'tail' ? (hasTail ? 'warn' : 'block') : code === 'nose' ? (hasNose ? 'warn' : 'block') : severity
  const place = placeOf(finding.detail)
  const where = place.cell !== undefined ? `第 ${place.cell} 格：` : place.angle !== undefined ? `${place.angle}：` : ''
  const bodyText: Partial<Record<AuditCode, string>> = { mouth: '嘴部和定妆图有差异', limbs: '身体或爪子和定妆图有差异', tail: '尾巴和定妆图有差异', nose: '鼻子和定妆图有差异' }
  const text = `${where}${allowBody && bodyText[code] ? bodyText[code] : code === 'tail' && !hasTail ? '多出了尾巴' : code === 'nose' && !hasNose ? '长出了鼻子' : LEVEL_TEXT[code]}`
  return { code, level, text, raw: finding.detail, ...place }
}

export function reportAll(findings: (AuditFinding | string)[], hasTail: boolean, hasNose = false, allowBody = false): AuditReport[] {
  return findings.map((finding) => toReport(typeof finding === 'string' ? findingOf(finding) : finding, hasTail, hasNose, allowBody))
}

export function splitReports(reports: AuditReport[]): { issues: string[]; warnings: string[]; reports: AuditReport[] } {
  const seen = new Set<string>()
  const unique = reports.filter((one) => {
    const key = `${one.level}|${one.text}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return {
    issues: unique.filter((one) => one.level === 'block').map((one) => one.text),
    warnings: unique.filter((one) => one.level === 'warn').map((one) => one.text),
    reports: unique,
  }
}
