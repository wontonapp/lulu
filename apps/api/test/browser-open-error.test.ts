import { describe, expect, it } from 'vitest'

import { browserOpenFailure } from '../src/exec.js'

const PREVIEW = 'http://172.30.0.1:3027'

describe('browser open failures', () => {
  it('names an unreachable preview as not published, not a generic failure', () => {
    expect(browserOpenFailure('page.goto: net::ERR_CONNECTION_REFUSED at http://172.30.0.1:3027/p/x', `${PREVIEW}/p/x`, PREVIEW)).toEqual({
      category: 'preview_not_published',
      message: expect.stringMatching(/preview_(new|update)/),
    })
  })

  it('separates a dead local server from a missing file', () => {
    expect(browserOpenFailure('net::ERR_CONNECTION_REFUSED', 'http://localhost:8000/x', PREVIEW)?.category).toBe('target_unreachable')
    expect(browserOpenFailure('net::ERR_FILE_NOT_FOUND at file:///task/public/x.html', 'file:///task/public/x.html', PREVIEW)).toEqual({
      category: 'invalid_input',
      message: expect.stringContaining('先写好文件'),
    })
  })

  it('leaves other navigation errors to the caller', () => {
    expect(browserOpenFailure('net::ERR_ABORTED', 'http://example.com', PREVIEW)).toBeNull()
  })
})
