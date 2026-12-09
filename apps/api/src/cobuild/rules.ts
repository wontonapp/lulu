import { isIP } from 'node:net'

import { HttpError } from '../tasks.js'

function isTestPath(name: string): boolean {
  return /(^|\/)(tests?|__tests__)\//.test(name) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(name)
}

function isProtectedPath(name: string): boolean {
  return (
    /^(package(-lock)?|npm-shrinkwrap|pnpm-lock|yarn)\.(json|yaml)$/.test(name) ||
    /^tsconfig[^/]*\.json$/.test(name) ||
    /(^|\/)eslint\.config\./.test(name) ||
    name.startsWith('.github/') ||
    name.startsWith('scripts/check')
  )
}

/** Tests and build config stay read-only; a bug fix may add one reproduction test. */
export function validateTests(names: { path: string; status: string }[], cardType: string): void {
  const touched = names.filter((file) => isTestPath(file.path) || isProtectedPath(file.path))
  const changed = touched.filter((file) => file.status !== 'A')
  if (changed.length > 0) throw new HttpError(403, 'protected', `已有测试或配置不能改：${changed.map((file) => file.path).join('、')}`)
  const added = touched.filter((file) => file.status === 'A')
  if (added.length > 0 && cardType !== 'bugfix') throw new HttpError(403, 'protected', '只有修 bug 的卡能新增复现测试')
  if (added.length > 1) throw new HttpError(403, 'protected', '一次只能新增一条复现测试')
}

const RESERVED_PORTS = new Set([22, 80, 443, 3020, 3021, 3022, 3023, 3024, 3025, 3026, 3080, 3443, 19410, 19411])
function reservedPort(port: number): boolean {
  return RESERVED_PORTS.has(port) || (port >= 21800 && port <= 22599)
}

/** Preview pages publish static output only, so every internal host is reached by IP and a fixed port. */
export function validateNetwork(raw: string, ports: unknown[]): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return
  }
  if (typeof parsed !== 'object' || parsed === null) return
  const origins = (parsed as { capabilities?: { network?: { origins?: unknown[] } } }).capabilities?.network?.origins ?? []
  for (const origin of origins) {
    if (typeof origin !== 'string') continue
    const url = new URL(origin)
    if (isIP(url.hostname) === 0) throw new HttpError(403, 'protected', `网页要连的主机要用 IP：${url.hostname}`)
    if (url.port !== '' && reservedPort(Number(url.port))) throw new HttpError(403, 'protected', `端口 ${url.port} 是平台保留的`)
  }
  for (const port of ports) {
    if (typeof port === 'number' && reservedPort(port)) throw new HttpError(403, 'protected', `端口 ${port} 是平台保留的`)
  }
}

