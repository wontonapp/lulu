import { expect, it } from 'vitest'

import { resumeDraft } from '../src/features/settings/connectors-oauth-resume'

it('keeps secret fields out of the stored resume draft', () => {
  const raw = resumeDraft({ url: 'https://mcp.example/x' }, { token: 'secret', region: 'cn' }, [{ key: 'token', label: '令牌', secret: true }], 'p1')
  expect(raw).not.toContain('secret')
  expect(JSON.parse(raw)).toMatchObject({ fields: { region: 'cn' }, source: { url: 'https://mcp.example/x' } })
})
