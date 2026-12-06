import { createHash } from 'node:crypto'
import { chmod, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { ProxyAgent } from 'undici'

import { ConnectorError, type InstallField } from './types.js'

const run = promisify(execFile)
const MAX_BYTES = 100 * 1024 * 1024

interface Manifest {
  manifest_version?: string
  server?: {
    type?: string
    entry_point?: string
    mcp_config?: { command?: string; args?: string[]; env?: Record<string, string> }
  }
  user_config?: Record<string, { type?: string; title?: string; description?: string; sensitive?: boolean; required?: boolean; default?: string | number | boolean | string[] }>
  compatibility?: { platforms?: string[] }
}

export interface McpbStaged {
  dir: string
  command: string
  args: string[]
  env: Record<string, string>
  fields: InstallField[]
}

function template(value: string): string {
  return value.replace(/\$\{user_config\.(\w+)\}/g, (_, name: string) => `\${${name}}`)
}

/** A default becomes a string the install form can show. */
function defaultText(value: string | number | boolean | string[] | undefined): string | undefined {
  if (value === undefined) return undefined
  return Array.isArray(value) ? value.join('\n') : String(value)
}

/**
 * Downloads, verifies and unpacks an MCPB into the user's home. The manifest is
 * untrusted input; paths are checked to stay inside the package.
 */
export async function stageMcpb(input: {
  url: string
  sha256: string
  dataDir: string
  home: string
  previewId: string
  proxy: string
}): Promise<McpbStaged> {
  const temp = path.join(input.dataDir, 'connector-tmp', input.previewId)
  await rm(temp, { recursive: true, force: true })
  await mkdir(temp, { recursive: true })
  const archive = path.join(temp, 'package.mcpb')
  const dispatcher = input.proxy ? new ProxyAgent(input.proxy) : undefined
  try {
    const response = await fetch(input.url, {
      redirect: 'follow',
      ...(dispatcher ? { dispatcher } : {}),
    } as RequestInit).finally(() => void dispatcher?.close())
    if (!response.ok) throw new ConnectorError('upstream_error', `下载 MCPB 失败：${response.status}`)
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > MAX_BYTES) throw new ConnectorError('upstream_error', 'MCPB 超过 100 MB')
    await writeFile(archive, buffer)
    const digest = createHash('sha256').update(buffer).digest('hex')
    if (digest !== input.sha256.toLowerCase()) throw new ConnectorError('upstream_error', 'MCPB 的 SHA-256 对不上')


    await run('unzip', ['-qq', '-o', archive, '-d', temp], { timeout: 60_000 })
    const raw = JSON.parse(await readFile(path.join(temp, 'manifest.json'), 'utf8')) as Manifest
    if (!['0.1', '0.2', '0.3', '0.4'].includes(raw.manifest_version ?? '')) throw new ConnectorError('upstream_error', 'MCPB 版本不认识')
    const server = raw.server
    const entry = server?.entry_point ?? ''
    if (!entry || entry.startsWith('/') || entry.split('/').includes('..')) throw new ConnectorError('upstream_error', 'MCPB 入口路径不对')
    const type = server?.type
    if (!['node', 'python', 'binary', 'uv'].includes(type ?? '')) throw new ConnectorError('upstream_error', 'MCPB 服务器类型不认识')

    const dir = `/home/.connectors/${input.previewId}`
    const target = path.join(input.home, '.connectors', input.previewId)
    await rm(target, { recursive: true, force: true })
    await mkdir(path.dirname(target), { recursive: true })
    await cp(temp, target, { recursive: true })
    await chmodTree(target, 0o777)

    const fields: InstallField[] = Object.entries(raw.user_config ?? {}).map(([key, field]) => ({
      key,
      label: field.title ?? key,
      description: field.description,
      secret: field.sensitive === true,
      required: field.required === true,
      ...(defaultText(field.default) !== undefined ? { def: defaultText(field.default) } : {}),
    }))
    const config = server?.mcp_config ?? {}
    const env = Object.fromEntries(Object.entries(config.env ?? {}).map(([key, value]) => [key, template(value)]))
    const replace = (value: string): string => template(value).replaceAll('${__dirname}', dir).replaceAll('{dir}', dir)
    const args = (config.args ?? []).map(replace)
    const base = config.command && (config.args?.length ?? 0) > 0
      ? replace(config.command)
      : type === 'binary' ? `${dir}/${entry}` : type === 'node' ? `node ${dir}/${entry}` : type === 'uv' ? `/usr/local/bin/uv run --project ${dir}` : `python3 ${dir}/${entry}`
    const command = args.length ? base : `${base} ${config.command ? replace(config.command) : ''}`.trim()
    return { dir, command, args, env, fields }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function chmodTree(dir: string, mode: number): Promise<void> {
  await chmod(dir, mode).catch(() => undefined)
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name)
    await chmod(full, mode).catch(() => undefined)
    if (entry.isDirectory()) await chmodTree(full, mode)
  }
}
