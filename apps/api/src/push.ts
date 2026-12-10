import { readFileSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import path from 'node:path'

import { HttpsProxyAgent } from 'https-proxy-agent'
import * as webpush from 'web-push'

import { publicLink } from './public-origin.js'
import type { ApiConfig } from './config.js'
import type { Db } from './db.js'

export interface PushPayload {
  title: string
  body: string
  url: string
  tag: string
}

/**
 * Web Push (VAPID). The push services sit behind the GFW, so sends and the
 * reachability probe go through the configured HTTP proxy. Keys live next to
 * the data so a redeploy keeps the same subscriptions valid.
 */
export class Pusher {
  readonly #deps: { config: ApiConfig; db: Db }
  readonly #vapid: { publicKey: string; privateKey: string }
  #reachable: { at: number; value: boolean } | null = null

  constructor(deps: { config: ApiConfig; db: Db }) {
    this.#deps = deps
    const file = path.join(deps.config.dataDir, 'push-vapid.json')
    try {
      this.#vapid = JSON.parse(readFileSync(file, 'utf8')) as { publicKey: string; privateKey: string }
    } catch {
      this.#vapid = webpush.generateVAPIDKeys()
      writeFileSync(file, JSON.stringify(this.#vapid), { mode: 0o600 })
    }
  }

  get publicKey(): string {
    return this.#vapid.publicKey
  }

  #agent(): HttpsProxyAgent<string> | undefined {
    return this.#deps.config.pushProxy ? new HttpsProxyAgent(this.#deps.config.pushProxy) : undefined
  }

  #details(): NonNullable<webpush.RequestOptions['vapidDetails']> {
    return {
      subject: `mailto:zing@${this.#deps.config.appPublicOrigin ? publicLink(this.#deps.config.appPublicOrigin, '/') ? new URL(this.#deps.config.appPublicOrigin).hostname : 'localhost' : 'localhost'}`,
      publicKey: this.#vapid.publicKey,
      privateKey: this.#vapid.privateKey,
    }
  }

  async reachable(): Promise<boolean> {
    if (this.#reachable && Date.now() - this.#reachable.at < 60_000) return this.#reachable.value
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const request = https.request(
      {
        method: 'HEAD',
        host: 'fcm.googleapis.com',
        path: '/fcm/send/ping',
        timeout: 6_000,
        ...(this.#agent() ? { agent: this.#agent() } : {}),
      },
      (response) => {
        response.resume()
        resolve((response.statusCode ?? 500) < 500)
      },
    )
    request.on('timeout', () => request.destroy())
    request.on('error', () => resolve(false))
    request.end()
    const value = await promise
    this.#reachable = { at: Date.now(), value }
    return value
  }

  async send(userId: string, payload: PushPayload): Promise<{ sent: number; error?: string }> {
    const subscriptions = this.#deps.db.pushSubscriptions(userId)
    if (subscriptions.length === 0) return { sent: 0 }
    if (!(await this.reachable())) return { sent: 0, error: '推送服务连不上' }
    let sent = 0
    let error: string | undefined
    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          await webpush.sendNotification(
            { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
            JSON.stringify(payload),
            { vapidDetails: this.#details(), TTL: 6 * 60 * 60, ...(this.#deps.config.pushProxy ? { proxy: this.#deps.config.pushProxy } : {}) },
          )
          sent += 1
        } catch (failure) {
          const status = failure && typeof failure === 'object' && 'statusCode' in failure ? failure.statusCode : undefined
          if (status === 404 || status === 410) this.#deps.db.removePushEndpoint(subscription.endpoint)
          else error = failure instanceof Error ? failure.message : String(failure)
        }
      }),
    )
    return { sent, ...(error ? { error } : {}) }
  }
}
