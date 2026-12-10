import { cn } from '@/lib/utils'

import { MailLine, Plug } from './icons-core'

const Brand = ({ src, className }: { src: string; className?: string }) => (
  <span className={cn('relative inline-block overflow-hidden rounded-[22%] after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-inset after:ring-black/8 dark:after:ring-0', className)}>
    <img src={src} alt="" aria-hidden draggable={false} className="block size-full object-contain" />
  </span>
)

export const WechatLogo = ({ className }: { className?: string }) => <Brand src="/brand/wechat.png" className={className} />

export const FeishuLogo = ({ className }: { className?: string }) => <Brand src="/brand/feishu.png" className={className} />

export const DingtalkLogo = ({ className }: { className?: string }) => <Brand src="/brand/dingtalk.png" className={className} />

export const WecomLogo = ({ className }: { className?: string }) => <Brand src="/brand/wecom.png" className={className} />

export const BaiduNetdiskLogo = ({ className }: { className?: string }) => <Brand src="/brand/baidu-netdisk.png" className={className} />

export const MailLogo = ({ className }: { className?: string }) => (
  <span className={cn('grid place-items-center rounded-[22%] bg-[var(--icon-chat)] text-white', className)}>
    <MailLine className="size-2/3" color="currentColor" />
  </span>
)

export type PlatformLogo = (props: { className?: string }) => React.ReactElement
const PLATFORMS: Record<string, PlatformLogo> = {
  wechat: WechatLogo,
  wecom: WecomLogo,
  feishu: FeishuLogo,
  dingtalk: DingtalkLogo,
  'baidu-netdisk': BaiduNetdiskLogo,
  email: MailLogo,
}

export const PLATFORM_IDS = Object.keys(PLATFORMS)

/** Platform id from a connector key such as `catalog/feishu` or `installed/wecom`. */
export function platformIdOf(key: string): string | null {
  const bare = key.replace(/^(catalog|installed|market)\//, '')
  return Object.hasOwn(PLATFORMS, bare) ? bare : null
}

const PLATFORM_NAMES: Record<string, string> = {
  微信: 'wechat', 企业微信: 'wecom', 飞书: 'feishu', 钉钉: 'dingtalk', '百度网盘': 'baidu-netdisk', 邮箱: 'email',
}

const SLUG_NAMES: Record<string, string> = {
  wechat: 'wechat', wecom: 'wecom', lark: 'feishu', larksuite: 'feishu', feishu: 'feishu', dingtalk: 'dingtalk',
}
const SLUG_SUFFIXES = new Set(['mcp', 'cli', 'bot', 'server', 'openapi', 'im', 'doc', 'docs', 'tools'])
const NAMESPACES = new Set(['com', 'io', 'org', 'cn', 'net'])

function samePlatform(word: string, id: string): boolean {
  return PLATFORM_NAMES[word] === id || SLUG_NAMES[word] === id
}

/** Market rows carry a title only: an exact platform name, or a slug plus connector suffixes. */
export function platformIdOfName(name: string): string | null {
  const clean = name.trim()
  if (Object.hasOwn(PLATFORM_NAMES, clean)) return PLATFORM_NAMES[clean]!
  const tokens = clean.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  for (const [index, token] of tokens.entries()) {
    let id: string | null = null
    let step = 1
    if (token === 'wechat' && tokens[index + 1] === 'work') { id = 'wecom'; step = 2 }
    else if (token === 'baidu' && tokens[index + 1] === 'netdisk') { id = 'baidu-netdisk'; step = 2 }
    else if (Object.hasOwn(SLUG_NAMES, token)) id = SLUG_NAMES[token]!
    if (id === null) continue
    const before = tokens.slice(0, index)
    const rest = tokens.slice(index + step)
    if (!before.every((word) => SLUG_SUFFIXES.has(word) || NAMESPACES.has(word) || samePlatform(word, id!))) continue
    if (!rest.every((word) => SLUG_SUFFIXES.has(word) || samePlatform(word, id!))) continue
    return id
  }
  return null
}

/** Known platform gets its brand mark; anything else falls back to the plug. */
export function PlatformIcon({ id, className }: { id: string | null; className?: string }) {
  if (id === null || !Object.hasOwn(PLATFORMS, id)) return <Plug className={className} />
  const Logo = PLATFORMS[id]!
  return <Logo className={className} />
}
