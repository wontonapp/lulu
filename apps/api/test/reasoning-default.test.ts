import { expect, it } from 'vitest'

import { loadConfig } from '../src/config.js'

it('defaults the main model to max reasoning with output headroom', () => {
  const config = loadConfig({ NODE_ENV: 'test' })
  expect(config.modelReasoning).toBe('max')
  expect(config.modelMaxOutputTokens).toBe(24_576)
})

it('lets MODEL_REASONING override', () => {
  expect(loadConfig({ NODE_ENV: 'test', MODEL_REASONING: 'low' }).modelReasoning).toBe('low')
  expect(loadConfig({ NODE_ENV: 'test', MODEL_REASONING: '' }).modelReasoning).toBe('max')
})

it('refuses an unknown MODEL_REASONING and lists the legal values', () => {
  expect(() => loadConfig({ NODE_ENV: 'test', MODEL_REASONING: 'medium' })).toThrow(/MODEL_REASONING must be one of none, low, high, max, got "medium"/)
  expect(() => loadConfig({ NODE_ENV: 'test', MODEL_REASONING: 'HIGH' })).toThrow(/got "HIGH"/)
})
