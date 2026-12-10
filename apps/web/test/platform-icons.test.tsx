// @vitest-environment jsdom
import { stat } from 'node:fs/promises'
import path from 'node:path'

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { PLATFORM_IDS, platformIdOf, platformIdOfName, PlatformIcon } from '../src/components/platform-icons'

describe('platform matching', () => {
  it('maps catalog and installed keys exactly', () => {
    expect(platformIdOf('catalog/feishu')).toBe('feishu')
    expect(platformIdOf('installed/wecom')).toBe('wecom')
    expect(platformIdOf('catalog/baidu-netdisk')).toBe('baidu-netdisk')
    expect(platformIdOf('toString')).toBeNull()
    expect(platformIdOf('catalog/custom')).toBeNull()
  })

  it('takes exact Chinese names but not derived products', () => {
    expect(platformIdOfName('飞书')).toBe('feishu')
    expect(platformIdOfName('邮箱')).toBe('email')
    expect(platformIdOfName('邮件模板生成')).toBeNull()
    expect(platformIdOfName('微信读书')).toBeNull()
    expect(platformIdOfName('微信公众号文章下载')).toBeNull()
  })

  it('takes English slugs only as whole tokens', () => {
    expect(platformIdOfName('lark-mcp')).toBe('feishu')
    expect(platformIdOfName('feishu mcp')).toBe('feishu')
    expect(platformIdOfName('com.feishu/mcp-server')).toBe('feishu')
    expect(platformIdOfName('飞书 (Feishu)')).toBe('feishu')
    expect(platformIdOfName('wecom-cli')).toBe('wecom')
    expect(platformIdOfName('WeChat Work')).toBe('wecom')
    expect(platformIdOfName('WeChat Work MCP')).toBe('wecom')
    expect(platformIdOfName('dingtalk-bot')).toBe('dingtalk')
    expect(platformIdOfName('baidu-netdisk tools')).toBe('baidu-netdisk')
    expect(platformIdOfName('email-summary')).toBeNull()
    expect(platformIdOfName('lark-parser')).toBeNull()
    expect(platformIdOfName('meadow-lark')).toBeNull()
    expect(platformIdOfName('pay-wechat')).toBeNull()
    expect(platformIdOfName('微信支付 (WeChat)')).toBeNull()
    expect(platformIdOfName('WeChat Work Pay')).toBeNull()
    expect(platformIdOfName('feishu-dingtalk')).toBeNull()
    expect(platformIdOfName('wechat-pay')).toBeNull()
    expect(platformIdOfName('wechat-read')).toBeNull()
    expect(platformIdOfName('wechat-article-exporter')).toBeNull()
  })
})

afterEach(cleanup)

describe('platform brand assets', () => {
  it('renders an existing non-empty asset for every brand platform', async () => {
    for (const id of PLATFORM_IDS.filter((one) => one !== 'email')) {
      const { container, unmount } = render(<PlatformIcon id={id} />)
      const src = container.querySelector('img')?.getAttribute('src')
      expect(src, id).toBeTruthy()
      const file = path.resolve(import.meta.dirname, '../public', src!.replace(/^\//, ''))
      expect((await stat(file)).size, id).toBeGreaterThan(0)
      unmount()
    }
  })

  it('draws the generic mail with the Kubai icon instead of the plug fallback', () => {
    const mail = render(<PlatformIcon id="email" />).container.innerHTML
    const fallback = render(<PlatformIcon id={null} />).container.innerHTML
    expect(mail).toContain('<svg')
    expect(mail).not.toBe(fallback)
  })
})
