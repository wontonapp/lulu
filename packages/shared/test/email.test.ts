import { describe, expect, it } from 'vitest'

import { emailPreset, EMAIL_PRESETS } from '../src/email.js'

describe('email presets', () => {
  it('maps every listed domain to its own server', () => {
    for (const preset of EMAIL_PRESETS) {
      for (const domain of preset.domains) {
        expect(emailPreset(`person@${domain}`)).toEqual(preset)
      }
    }
  })

  it('matches subdomains, trims, and ignores case', () => {
    expect(emailPreset('  Person@MAIL.QQ.COM ')).toMatchObject({ imapHost: 'imap.qq.com' })
  })

  it('leaves unknown domains empty', () => {
    expect(emailPreset('person@example.test')).toBeUndefined()
    expect(emailPreset('')).toBeUndefined()
    expect(emailPreset('qq.com')).toBeUndefined()
  })
})
