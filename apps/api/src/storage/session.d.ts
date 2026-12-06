import '@fastify/multipart'

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by A1's auth hook once accounts land; the storage plugin reads it. */
    sessionUser?: string
    user?: { id: string; role: 'admin' | 'member' }
  }
}
