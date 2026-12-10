import type { Cidr } from '../webhook.js'
import { parseWebhookUrl, validateWebhook } from '../webhook.js'

export type WebhookPlatform = 'feishu' | 'wecom' | 'dingtalk' | 'other'

/** Which chat product a robot URL belongs to; unknown URLs are kept as-is. */
export function platformOf(raw: string): WebhookPlatform {
  try {
    const host = new URL(raw).hostname
    if (host === 'qyapi.weixin.qq.com') return 'wecom'
    if (host === 'oapi.dingtalk.com') return 'dingtalk'
    if (host.endsWith('feishu.cn') || host.endsWith('larksuite.com')) return 'feishu'
    return 'other'
  } catch {
    return 'other'
  }
}

/**
 * One channel per platform, stored as JSON in the old single-webhook column.
 * A plain URL from older rows is read as the platform it points at.
 */
export function parseWebhooks(raw: string | null): Partial<Record<WebhookPlatform, string>> {
  if (!raw) return {}
  if (!raw.trim().startsWith('{')) return { [platformOf(raw)]: raw.trim() }
  try {
    const value = JSON.parse(raw) as Record<string, unknown>
    const out: Partial<Record<WebhookPlatform, string>> = {}
    for (const [key, url] of Object.entries(value)) {
      if (typeof url === 'string' && url.trim() !== '' && ['feishu', 'wecom', 'dingtalk', 'other'].includes(key)) out[key as WebhookPlatform] = url.trim()
    }
    return out
  } catch {
    return { [platformOf(raw)]: raw.trim() }
  }
}

export function serializeWebhooks(map: Partial<Record<WebhookPlatform, string>>): string | null {
  const live = Object.fromEntries(Object.entries(map).filter(([, url]) => typeof url === 'string' && url !== ''))
  return Object.keys(live).length === 0 ? null : JSON.stringify(live)
}

/** Every configured channel, deduplicated by URL. */
export function webhookTargets(raw: string | null): { platform: WebhookPlatform; url: string }[] {
  const seen = new Set<string>()
  const out: { platform: WebhookPlatform; url: string }[] = []
  for (const [platform, url] of Object.entries(parseWebhooks(raw))) {
    if (!url || seen.has(url)) continue
    seen.add(url)
    out.push({ platform: platform as WebhookPlatform, url })
  }
  return out
}

export async function checkWebhook(raw: string, allow: Cidr[]): Promise<void> {
  const url = parseWebhookUrl(raw)
  await validateWebhook(url.toString(), allow)
}
