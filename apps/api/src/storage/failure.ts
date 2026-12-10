import type { FastifyReply } from 'fastify'

import { StorageError } from '@atelier/storage'

import { UploadError } from '../upload/finish.js'

interface FailureOptions {
  upload?: boolean
  symlink?: boolean
}

/** Shared HTTP mapping for storage and upload failures. */
export function storageFailure(reply: FastifyReply, error: unknown, options: FailureOptions = {}): FastifyReply {
  if (options.upload === true && error instanceof UploadError) {
    return reply.code(error.status).send({ error: { code: error.code, message: error.message } })
  }
  if (error instanceof StorageError) {
    return reply.code(error.status).send({ error: { code: error.code === 'escape' ? 'invalid_input' : error.code, message: error.message } })
  }
  const failure = error as NodeJS.ErrnoException
  if (failure.code === 'ENOENT') return reply.code(404).send({ error: { code: 'not_found', message: 'not found' } })
  if (options.symlink === true && (failure.code === 'ELOOP' || failure.code === 'ENOTDIR' || failure.code === 'ESAFEPATH')) {
    return reply.code(400).send({ error: { code: 'invalid_input', message: 'path crosses a symlink or is not a directory' } })
  }
  if (failure.code === 'EEXIST') return reply.code(409).send({ error: { code: 'conflict', message: 'already exists' } })
  throw error
}
