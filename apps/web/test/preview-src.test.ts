// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import sources from '../../../deploy/preview-sources.json'
import { previewSrc } from '../src/lib/preview'

const funnel = sources.parents.find((entry) => entry.funnel === true)!
const funnelUrl = new URL(funnel.parent)

/** Call shape with no API origin; the entry-list fallback must stay intact. */
const at = (here: URL, publicEnabled = true) => (url: string) => previewSrc(url, null, here, publicEnabled)

describe('previewSrc', () => {
  it('moves http path previews onto the plain preview port', () => {
    expect(at(new URL('http://192.0.2.10:3020/'))('http://192.0.2.10:3020/p/t1/a.html?exp=1&sig=x')).toBe(
      'http://192.0.2.10:3027/p/t1/a.html?exp=1&sig=x',
    )
  })

  it('uses the preview name over TLS on the atelier.test names', () => {
    const on = at(new URL('https://z.atelier.test/'))
    expect(on('http://192.0.2.10:3020/p/t1/a.html?exp=1&sig=x')).toBe('https://page.atelier.test:8889/p/t1/a.html?exp=1&sig=x')
    expect(on('https://page.atelier.test:8889/p/t1/a.html?exp=1&sig=x')).toBe('https://page.atelier.test:8889/p/t1/a.html?exp=1&sig=x')
    expect(at(new URL('https://lan.zing.atelier.test/'))('/p/t1/a.html?exp=1&sig=x')).toBe('https://page.atelier.test:8889/p/t1/a.html?exp=1&sig=x')
  })

  it('keeps the TLS preview port when the app was opened by IP', () => {
    expect(at(new URL('https://192.0.2.10/'))('http://192.0.2.10:3020/p/t1/a.html?exp=1&sig=x')).toBe(
      'https://192.0.2.10:3025/p/t1/a.html?exp=1&sig=x',
    )
  })

  it('follows the name the app was opened with', () => {
    expect(at(new URL('http://atelier.local:3020/'))('/p/t1/a.html?exp=1&sig=x')).toBe('http://atelier.local:3027/p/t1/a.html?exp=1&sig=x')
  })

  it('moves the funnel app to its page node', () => {
    expect(at(funnelUrl)('/p/t1/a.html?exp=1&sig=x')).toBe(`${funnel.preview}/p/t1/a.html?exp=1&sig=x`)
    expect(at(funnelUrl, false)('/p/t1/a.html?exp=1&sig=x')).toBe(`${funnel.preview}/p/t1/a.html?exp=1&sig=x`)
  })

  it('keeps a 443 preview exact when the app is on a non-443 port', () => {
    const here = new URL('https://port.atelier.test:8888/')
    const list = {
      parents: [...sources.parents, { parent: 'https://port.atelier.test:8888', preview: 'https://port.atelier.test', public: true }],
      patterns: sources.patterns,
    }
    expect(previewSrc('/p/t1/a.html?exp=1&sig=x', null, here, true, list)).toBe('https://port.atelier.test/p/t1/a.html?exp=1&sig=x')
  })

  it('drops the public preview name in local-only builds', () => {
    const zing = at(new URL('https://zing.atelier.test/'), false)
    expect(zing('http://192.0.2.10:3020/p/t1/a.html?exp=1&sig=x')).toBe('https://zing.atelier.test:3025/p/t1/a.html?exp=1&sig=x')
    expect(at(new URL('http://192.0.2.10:3020/'), false)('/p/t1/a.html?exp=1&sig=x')).toBe(
      'http://192.0.2.10:3027/p/t1/a.html?exp=1&sig=x',
    )
  })

  // The temporary instances sit on their own preview port; the API tells the
  // client that origin, and it must win over every guess above.
  it('uses the origin the API reports', () => {
    const here = new URL('http://127.0.0.1:3312/')
    expect(previewSrc('/p/t1/a.html?exp=1&sig=x', 'http://127.0.0.1:3313', here)).toBe('http://127.0.0.1:3313/p/t1/a.html?exp=1&sig=x')
    expect(previewSrc('http://192.0.2.10:3027/p/t1/a.html', 'http://192.0.2.10:3027', here)).toBe(
      'http://192.0.2.10:3027/p/t1/a.html',
    )
  })

  it('leaves non-preview links alone', () => {
    expect(previewSrc('https://example.com/x.html', 'http://127.0.0.1:3313', new URL('http://127.0.0.1:3312/'))).toBe('https://example.com/x.html')
  })
})
