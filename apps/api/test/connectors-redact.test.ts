import { expect, it } from 'vitest'

import { collectNeedles, redactData, redactSchema, redactText } from '../src/connectors/redact.js'

it('removes values, keys and common token shapes', () => {
  const needles = collectNeedles(['supersecret-123'])
  const text = redactText('Bearer supersecret-123 and sk-abcdefghijk', needles)
  expect(text).not.toContain('supersecret-123')
  expect(text).not.toContain('sk-abcdefghijk')
  const deep = redactData({ Authorization: 'supersecret-123', nested: { token: 'supersecret-123' }, note: 'x supersecret-123 y' }, needles) as Record<string, unknown>
  expect(deep.Authorization).toBe('[REDACTED]')
  expect((deep.nested as Record<string, string>).token).toBe('[REDACTED]')
  expect(deep.note).toBe('x [REDACTED] y')
})

it('fails closed past the depth cap', () => {
  let value: Record<string, unknown> = { token: 'supersecret-123' }
  for (let i = 0; i < 15; i += 1) value = { nested: value }
  const text = JSON.stringify(redactData(value, collectNeedles(['supersecret-123'])))
  expect(text).not.toContain('supersecret-123')
})

it('redacts encoded OAuth token variants and schemas', () => {
  const token = 'opaque/token value'
  const needles = collectNeedles([], [token])
  expect(redactText(`x=${encodeURIComponent(token)}`, needles)).not.toContain(encodeURIComponent(token))
  expect(redactText(Buffer.from(token).toString('base64'), needles)).toBe('[REDACTED]')
  const schema = { type: 'object', properties: { x: { default: token } } }
  expect(JSON.stringify(redactData(schema, needles))).not.toContain(token)
})

it('covers JSON-escaped secrets and keeps schemas shaped', () => {
  const token = 'a"b\\c-secret'
  const needles = collectNeedles([], [token])
  const escaped = JSON.stringify({ x: token }).slice(1, -1)
  expect(redactText(escaped, needles)).not.toContain(token)
  let schema: Record<string, unknown> = { type: 'object', properties: { token: { default: token } } }
  for (let i = 0; i < 20; i += 1) schema = { type: 'object', properties: { nested: schema } }
  const shaped = JSON.stringify(redactSchema(schema, needles))
  expect(shaped).not.toContain(token)
  expect(shaped).toContain('"additionalProperties":true')
  let data: unknown = { value: token }
  for (let i = 0; i < 20; i += 1) data = { nested: data }
  const cut = JSON.stringify(redactData(data, needles))
  expect(cut).not.toContain(token)
  expect(cut).toContain('[TRUNCATED]')
})

it('does not crash on undefined past the depth cap', () => {
  let value: Record<string, unknown> = { leaf: undefined }
  for (let i = 0; i < 15; i += 1) value = { nested: value }
  expect(() => redactData(value, [])).not.toThrow()
  expect(JSON.stringify(redactData(value, []))).toContain('[TRUNCATED]')
})
