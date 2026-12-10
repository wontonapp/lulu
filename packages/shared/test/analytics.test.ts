import { describe, expect, it } from 'vitest'

import { ANALYTICS_EVENT_LABELS, ANALYTICS_EVENTS, ANALYTICS_FEATURES, ANALYTICS_VALUE_LABELS, analyticsValueLabel, describeAnalyticsEvent, validateAnalyticsEvent, type AnalyticsEventName } from '../src/analytics.js'

type Def = { type: string; options?: readonly string[] }

function sampleFor(def: Def): string | number | boolean {
  if (def.type === 'number') return 12
  if (def.type === 'boolean') return true
  if (def.type === 'enum') return def.options![0]!
  return '/tasks'
}

function sampleProps(name: AnalyticsEventName): Record<string, string | number | boolean> {
  const props: Record<string, string | number | boolean> = {}
  for (const [key, def] of Object.entries(ANALYTICS_EVENTS[name].props)) props[key] = sampleFor(def as Def)
  return props
}

describe('analytics catalog', () => {
  it('accepts every catalogued event with its declared fields', () => {
    for (const name of Object.keys(ANALYTICS_EVENTS) as AnalyticsEventName[]) {
      const result = validateAnalyticsEvent(name, sampleProps(name))
      expect(result.ok, name).toBe(true)
      if (result.ok) expect(result.feature).toBe(ANALYTICS_EVENTS[name].feature)
    }
  })

  it('gives every event its own Chinese label', () => {
    for (const name of Object.keys(ANALYTICS_EVENTS) as AnalyticsEventName[]) {
      expect(ANALYTICS_EVENT_LABELS[name], name).toBeTruthy()
      expect(ANALYTICS_EVENT_LABELS[name], name).not.toBe('其他')
    }
    expect(Object.keys(ANALYTICS_EVENT_LABELS).sort()).toEqual(Object.keys(ANALYTICS_EVENTS).sort())
  })

  it('has a Chinese label for every enum option', () => {
    for (const [name, definition] of Object.entries(ANALYTICS_EVENTS)) {
      for (const [key, def] of Object.entries(definition.props)) {
        if (def.type !== 'enum') continue
        for (const value of def.options) expect(ANALYTICS_VALUE_LABELS[key]?.[value], `${name}.${key}=${value}`).toBeTruthy()
      }
    }
  })

  it('translates boolean trade choices', () => {
    expect(analyticsValueLabel('accept', true)).toBe('接受')
    expect(describeAnalyticsEvent('trade.decided', '{"accept":false}')).toBe('处理交换（拒绝）')
  })

  it('translates known values and falls back to 其他', () => {
    expect(analyticsValueLabel('step', 'pet_picked')).toBe('选好噜噜')
    expect(analyticsValueLabel('kind', 'main')).toBe('主对话')
    expect(analyticsValueLabel('route', '/tasks')).toBe('任务列表')
    expect(analyticsValueLabel('code', 'whatever')).toBe('其他')
    expect(describeAnalyticsEvent('onboarding.step', '{"step":"pet_picked"}')).toBe('新手引导一步（选好噜噜）')
    expect(describeAnalyticsEvent('onboarding.step', '{"step":"pet_picked"}')).not.toContain('pet_picked')
    expect(describeAnalyticsEvent('page.view', '{bad json')).toBe('看页面')
  })

  it('has the onboarding completion event reserved for R37', () => {
    expect(analyticsValueLabel('kind', 'cobuild')).toBe('共建')
    expect(validateAnalyticsEvent('onboarding.completed', {}).ok).toBe(true)
  })

  it('gives every event a feature with a label', () => {
    for (const event of Object.values(ANALYTICS_EVENTS)) expect(ANALYTICS_FEATURES[event.feature as never]).toBeTruthy()
  })

  it('rejects unknown names, unknown fields, missing and wrongly typed fields', () => {
    expect(validateAnalyticsEvent('fake.event', {})).toEqual({ ok: false, reason: 'unknown event fake.event' })
    expect(validateAnalyticsEvent('page.view', { route: '/', extra: 1 })).toMatchObject({ ok: false })
    expect(validateAnalyticsEvent('page.view', {})).toEqual({ ok: false, reason: 'page.view.route is required' })
    expect(validateAnalyticsEvent('message.sent', { kind: 'main', chars: '9' })).toEqual({ ok: false, reason: 'message.sent.chars must be a finite number' })
    expect(validateAnalyticsEvent('message.sent', { kind: 'shout', chars: 1 })).toMatchObject({ ok: false })
    expect(validateAnalyticsEvent('message.sent', { kind: 'main', chars: 1, afterProactiveMs: undefined })).toMatchObject({ ok: true })
  })

  it('keeps strings behavioural: over 80 characters fail', () => {
    expect(validateAnalyticsEvent('error.shown', { code: 'x'.repeat(81), route: '/' })).toEqual({ ok: false, reason: 'error.shown.code is longer than 80' })
  })

  it('has no duplicate feature typo and every feature is used', () => {
    const used = new Set(Object.values(ANALYTICS_EVENTS).map((event) => event.feature))
    expect([...used].sort()).toEqual(Object.keys(ANALYTICS_FEATURES).sort())
  })
})
