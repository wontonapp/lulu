import { describe, expect, it } from 'vitest'

import { sanitizeSvg } from '../src/pages/assets.js'

const clean = (svg: string): string => sanitizeSvg(svg)

describe('svg cleaning', () => {
  it('drops self-closing and namespaced scripts, animation and foreignObject', () => {
    const out = clean('<svg xmlns="http://www.w3.org/2000/svg"><script href="data:text/javascript,alert(1)"/><s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script><animate onbegin="alert(1)" attributeName="x"/><set onbegin="alert(1)"/><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)"/></body></foreignObject><rect width="2"/></svg>')
    expect(out).not.toContain('<script')
    expect(out).not.toContain('onbegin')
    expect(out).not.toContain('onerror')
    expect(out).not.toContain('foreignObject')
    expect(out).toContain('<rect width="2"/>')
  })

  it('keeps attribute styling but drops style elements and style attributes', () => {
    const out = clean('<svg xmlns="http://www.w3.org/2000/svg"><style>.a{fill:url(https://x/a.svg#g)}</style><rect style="fill:red" fill="#f00"/></svg>')
    expect(out).not.toContain('<style')
    expect(out).not.toContain('style=')
    expect(out).toContain('fill="#f00"')
  })

  it('keeps only fragment references and internal url() paint', () => {
    const out = clean('<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs><use href="https://evil.example/x.svg#a"/><path fill="url(https://evil.example/x.svg#p)" stroke="url(#g)" d="M0 0"/></svg>')
    expect(out).not.toContain('https://')
    expect(out).toContain('stroke="url(#g)"')
    expect(out).toContain('d="M0 0"')
  })

  it('removes doctypes, entities and CDATA', () => {
    const out = clean('<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "><rect/>">]><svg xmlns="http://www.w3.org/2000/svg"><text><![CDATA[<rect/>]]></text></svg>')
    expect(out).not.toContain('DOCTYPE')
    expect(out).not.toContain('ENTITY')
    expect(out).not.toContain('CDATA')
    expect(out.startsWith('<svg')).toBe(true)
  })

  it('drops unknown tags with their content', () => {
    const out = clean('<svg xmlns="http://www.w3.org/2000/svg"><unknowntag><rect/></unknowntag><circle r="1"/></svg>')
    expect(out).not.toContain('unknowntag')
    expect(out).not.toContain('<rect')
    expect(out).toContain('<circle r="1"/>')
  })

  it('preserves case-sensitive svg names', () => {
    const out = clean('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4" preserveAspectRatio="none"><linearGradient id="g"/></svg>')
    expect(out).toContain('viewBox="0 0 4 4"')
    expect(out).toContain('preserveAspectRatio="none"')
    expect(out).toContain('<linearGradient')
  })

  it('drops uppercase and any-attribute url() references', () => {
    const out = clean('<svg xmlns="http://www.w3.org/2000/svg"><rect fill="URL(https://x/a.svg#g)" filter="urL(#f)" mask="Url(data:image/png;base64,xx)"/></svg>')
    expect(out).not.toContain('https://')
    expect(out).not.toContain('data:')
    expect(out).toContain('filter="urL(#f)"')
    expect(out).not.toContain('fill=')
    expect(out).not.toContain('mask=')
  })

  it('drops an unclosed url() and survives href with url() syntax', () => {
    const out = clean('<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://evil.example/x"/><use href="url(https://evil.example/y)"/><rect fill="url(#a)"/></svg>')
    expect(out).not.toContain('evil.example')
    expect(out).toContain('fill="url(#a)"')
    expect(out).toMatch(/<rect fill="url\(#a\)"\/>/)
  })

  it('rejects a body that is not an svg', () => {
    expect(() => clean('<html><body/></html>')).toThrow()
  })
})
