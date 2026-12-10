import type { FastifyReply } from 'fastify'
import { describe, expect, it, vi } from 'vitest'

import { StorageError } from '@atelier/storage'

import { storageFailure } from '../src/storage/failure.js'

function reply(): FastifyReply & { body: unknown } {
  const out = {
    body: undefined as unknown,
    code: vi.fn(() => out),
    send: vi.fn((body: unknown) => {
      out.body = body
      return out
    }),
  }
  return out as unknown as FastifyReply & { body: unknown }
}

describe('storage failure mapping', () => {
  it('keeps an internal error internal', () => {
    const out = reply()
    storageFailure(out, new StorageError('internal', 'not initialised'))
    expect(out.code).toHaveBeenCalledWith(500)
    expect(out.body).toEqual({ error: { code: 'internal', message: 'not initialised' } })
  })

  it('reports a path escape as invalid input', () => {
    const out = reply()
    storageFailure(out, new StorageError('escape', 'outside'))
    expect(out.code).toHaveBeenCalledWith(400)
    expect((out.body as { error: { code: string } }).error.code).toBe('invalid_input')
  })
})
