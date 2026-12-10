import swagger from '@fastify/swagger'
import { jsonSchemaTransform, serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod'
import type { FastifyInstance } from 'fastify'
import type { OpenAPIV3_1 } from 'openapi-types'

export const ACTION_TAG = '站内动作'

/** Filtered catalog shared by the HTTP endpoint and the agent tool. */
export function siteActionsDocument(app: FastifyInstance): OpenAPIV3_1.Document {
  const document = app.swagger() as OpenAPIV3_1.Document
  const paths: Record<string, Record<string, unknown>> = {}
  for (const [path, item] of Object.entries(document.paths ?? {})) {
    const kept = Object.fromEntries(Object.entries(item ?? {}).filter(([, operation]) => {
      const tags = (operation as { tags?: string[] } | undefined)?.tags ?? []
      return tags.includes(ACTION_TAG)
    }))
    if (Object.keys(kept).length > 0) paths[path] = kept
  }
  return { ...document, paths } as OpenAPIV3_1.Document
}

/** OpenAPI 3.1 for the action catalog; other routes stay out of the public document. */
export async function registerOpenApi(app: FastifyInstance): Promise<void> {
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: '噜噜站内动作', version: '1', description: '标了「站内动作」的接口；读动作直接执行，写动作发起待确认提案。' },
    },
    transform: jsonSchemaTransform,
  })

  app.withTypeProvider<ZodTypeProvider>().get('/api/site-actions/openapi.json', { schema: { tags: ['内部'], summary: '站内动作接口清单' } }, async () => {
    return siteActionsDocument(app)
  })
}
