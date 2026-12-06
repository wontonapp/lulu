import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** Hostnames or IP literals, lowercased, de-duplicated, no ports or paths. */
export function normalizeDomains(input: string[]): string[] {
  const out = new Set<string>()
  for (const raw of input) {
    const text = raw.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0]?.split(':')[0] ?? ''
    if (text === '') continue
    if (!/^[a-z0-9.-]+$/.test(text) && !/^[0-9a-f:.]+$/.test(text)) throw new Error(`域名不对：${raw}`)
    out.add(text)
  }
  return [...out].sort()
}

function aclName(prefix: string, ip: string): string {
  return `${prefix}_${ip.replace(/\./g, '_').replace(/:/g, '_')}`
}

/**
 * Writes squid rules for connector traffic. Port 3129 only reaches domains a
 * user declared; the rest of the sandbox keeps unrestricted 3128, so Agent
 * browsing cannot break when a connector forgets a domain.
 *
 * One file per live container, because squid matches on source address:
 * refcounts keep a file until the last MCP process on that container is gone.
 */
export class ConnectorEgress {
  readonly #dir: string
  readonly #refs = new Map<string, number>()
  readonly #ips = new Map<string, Set<string>>()
  readonly #reload: () => Promise<void>

  constructor(dir: string, reload: () => Promise<void>) {
    this.#dir = dir
    this.#reload = reload
  }

  has(ip: string): boolean {
    return this.#refs.has(ip)
  }

  async hold(ip: string, userId: string, domains: string[]): Promise<void> {
    const refs = (this.#refs.get(ip) ?? 0) + 1
    this.#refs.set(ip, refs)
    const users = this.#ips.get(ip) ?? new Set<string>()
    users.add(userId)
    this.#ips.set(ip, users)
    await this.#write(ip, domains)
    await this.#reload()
  }

  async update(userId: string, domains: string[]): Promise<void> {
    let wrote = false
    for (const [ip, users] of this.#ips) {
      if (!users.has(userId)) continue
      await this.#write(ip, domains)
      wrote = true
    }
    if (wrote) await this.#reload()
  }

  async release(ip: string): Promise<void> {
    const refs = (this.#refs.get(ip) ?? 1) - 1
    if (refs > 0) {
      this.#refs.set(ip, refs)
      return
    }
    this.#refs.delete(ip)
    this.#ips.delete(ip)
    await rm(this.#file(ip), { force: true })
    await this.#reload()
  }

  async clear(): Promise<void> {
    this.#refs.clear()
    this.#ips.clear()
    await mkdir(this.#dir, { recursive: true })
    const entries = await readdir(this.#dir).catch(() => [] as string[])
    await Promise.all(entries.filter((name) => name.endsWith('.conf')).map((name) => rm(path.join(this.#dir, name), { force: true })))
  }

  #file(ip: string): string {
    return path.join(this.#dir, `ip-${ip.replace(/:/g, '_')}.conf`)
  }

  async #write(ip: string, domains: string[]): Promise<void> {
    const src = aclName('mcp_src', ip)
    const dst = aclName('mcp_dst', ip)
    const literal = domains.filter((domain) => /^[0-9.]+$/.test(domain) || domain.includes(':'))
    const names = domains.filter((domain) => !literal.includes(domain))
    const lines = [`acl ${src} src ${ip}`]
    if (names.length > 0) lines.push(`acl ${dst} dstdomain ${names.map((name) => (name.includes('.') ? `.${name}` : name)).join(' ')}`)
    if (literal.length > 0) lines.push(`acl ${dst}_ip dst ${literal.join(' ')}`)
    lines.push(`http_access allow mcp_port ${src}${names.length > 0 ? ` ${dst}` : ''}`)
    if (literal.length > 0) lines.push(`http_access allow mcp_port ${src} ${dst}_ip`)
    await mkdir(this.#dir, { recursive: true })
    await writeFile(this.#file(ip), `${lines.join('\n')}\n`)
  }
}
