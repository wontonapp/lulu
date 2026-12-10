export interface EmailPreset {
  domains: string[]
  name: string
  helpUrl: string
  imapHost: string
  imapPort: number
  smtpHost: string
  smtpPort: number
}

export const EMAIL_PRESETS: EmailPreset[] = [
  { domains: ['qq.com', 'foxmail.com'], name: 'QQ 邮箱', helpUrl: 'https://help.mail.qq.com/detail/106/985', imapHost: 'imap.qq.com', imapPort: 993, smtpHost: 'smtp.qq.com', smtpPort: 465 },
  { domains: ['163.com'], name: '网易邮箱', helpUrl: 'https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac286624f309a1a7089', imapHost: 'imap.163.com', imapPort: 993, smtpHost: 'smtp.163.com', smtpPort: 465 },
  { domains: ['126.com'], name: '网易邮箱', helpUrl: 'https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac286624f309a1a7089', imapHost: 'imap.126.com', imapPort: 993, smtpHost: 'smtp.126.com', smtpPort: 465 },
  { domains: ['yeah.net'], name: '网易邮箱', helpUrl: 'https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac286624f309a1a7089', imapHost: 'imap.yeah.net', imapPort: 993, smtpHost: 'smtp.yeah.net', smtpPort: 465 },
  { domains: ['tencent.com', 'exmail.qq.com'], name: '腾讯企业邮', helpUrl: 'https://open.work.weixin.qq.com/help2/pc/19886', imapHost: 'imap.exmail.qq.com', imapPort: 993, smtpHost: 'smtp.exmail.qq.com', smtpPort: 465 },
  { domains: ['aliyun.com', 'alibaba-inc.com'], name: '阿里邮箱', helpUrl: 'https://help.aliyun.com/zh/document_detail/36576.html', imapHost: 'imap.aliyun.com', imapPort: 993, smtpHost: 'smtp.aliyun.com', smtpPort: 465 },
  { domains: ['gmail.com', 'googlemail.com'], name: 'Gmail', helpUrl: 'https://support.google.com/mail/answer/7126229', imapHost: 'imap.gmail.com', imapPort: 993, smtpHost: 'smtp.gmail.com', smtpPort: 465 },
  { domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'], name: 'Outlook', helpUrl: 'https://support.microsoft.com/zh-cn/office/d088b986-291d-42b8-9564-9c414e2aa040', imapHost: 'outlook.office365.com', imapPort: 993, smtpHost: 'smtp.office365.com', smtpPort: 587 },
]

export function emailPreset(address: string): EmailPreset | undefined {
  const clean = address.trim().toLowerCase()
  if (!clean.includes('@')) return undefined
  const domain = clean.split('@').pop()!
  if (!domain) return undefined
  const exact = EMAIL_PRESETS.find((preset) => preset.domains.includes(domain))
  return exact ?? EMAIL_PRESETS.find((preset) => preset.domains.some((item) => domain.endsWith(`.${item}`)))
}
