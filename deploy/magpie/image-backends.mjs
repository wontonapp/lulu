#!/usr/bin/env node
// Rewrite only the transport fields of the configured image backends so the
// gateway can front them. id/label/device stay as configured: the scheduler
// uses device to serialize video and image work on the same card.
const list = JSON.parse(process.env.ATELIER_IMAGE_BACKENDS ?? '')
if (!Array.isArray(list) || list.length === 0) throw new Error('ATELIER_IMAGE_BACKENDS is empty')
const overrides = {
  baseUrl: process.env.IMAGE_BASE_URL,
  apiKeyFile: process.env.IMAGE_KEY_FILE,
  model: process.env.IMAGE_MODEL,
  healthUrl: process.env.IMAGE_HEALTH,
}
for (const [key, value] of Object.entries(overrides)) {
  if (!value) throw new Error(`missing ${key}`)
}
process.stdout.write(JSON.stringify(list.map(({ apiKey: _, ...backend }) => ({ ...backend, ...overrides }))))
