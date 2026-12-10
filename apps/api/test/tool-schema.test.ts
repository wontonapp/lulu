import { z } from 'zod'
import { describe, expect, it } from 'vitest'

import { parameterSchema } from '../src/agent.js'

describe('tool parameter schema', () => {
  it('carries the parameter description into the JSON schema the model sees', () => {
    const schema = parameterSchema({
      name: 'remember',
      description: 'x',
      category: 'task',
      mutating: false,
      parameters: [
        { name: 'temporary', type: 'boolean', description: 'True for one-off facts.', required: false },
      ],
    })
    const json = z.toJSONSchema(schema) as { properties?: Record<string, { description?: string }> }
    expect(json.properties?.temporary?.description).toBe('True for one-off facts.')
  })
})
