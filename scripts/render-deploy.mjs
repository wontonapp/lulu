#!/usr/bin/env node
// Renders the deployment files that carry site-specific values.
//
//   render-deploy.mjs <dest>              # deploy/local.env (or $ATELIER_LOCAL_ENV)
//   render-deploy.mjs --example <dest>    # deploy/local.env.example
//   render-deploy.mjs check               # example render must equal the files in deploy/
//
// Templates live in deploy/template/ and are the source for both the committed
// example files and the runtime copy under data/run/deploy/. Missing values
// stop the render with their names; there are no built-in defaults.
import { mkdtempSync, readFileSync, rmSync, mkdirSync, existsSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TEMPLATES = [
  'edge/nginx.conf',
  'edge/lan.conf',
  'edge/locations.conf',
  'edge/preview.conf',
  'edge/direct.conf',
  'edge/sse.conf',
  'preview-sources.json',
  'egress/squid.conf',
  'frp/frpc.toml',
  'systemd/demo-atelier-alert.service',
  'systemd/demo-atelier-backup.service',
]
// edge/preview.conf and edge/direct.conf have no tokens but still go through
// the renderer so every runtime file comes from one place.
const PLAIN = new Set(['edge/preview.conf', 'edge/direct.conf', 'edge/sse.conf'])

const TOKENS = {
  DOMAIN: 'ATELIER_DOMAIN',
  DOMAIN_PATTERN: null, // derived
  DOMAIN_SUFFIX: null, // derived
  APP_HOST: 'ATELIER_APP_HOST',
  APP_SHORT_HOST: 'ATELIER_APP_SHORT_HOST',
  PREVIEW_HOST: 'ATELIER_PREVIEW_HOST',
  LAN_APP_HOST: 'ATELIER_LAN_APP_HOST',
  LAN_PREVIEW_HOST: 'ATELIER_LAN_PREVIEW_HOST',
  FUNNEL_APP_HOST: 'ATELIER_FUNNEL_APP_HOST',
  FUNNEL_PREVIEW_HOST: 'ATELIER_FUNNEL_PREVIEW_HOST',
  FRP_TLS_REMOTE_PORT: null, // optional, 8888
  FRP_PREVIEW_REMOTE_PORT: null, // optional, 8889

  APP_PUBLIC_ORIGIN: null,
  APP_SHORT_PUBLIC_ORIGIN: null,
  APP_SERVER_NAMES: null,
  PREVIEW_PUBLIC_ORIGIN: null,
  PREVIEW_SERVER_NAME: null,
  PUBLIC_PORT_SUFFIX: null,
  PREVIEW_PORT_SUFFIX: null,
  HOST_IP: 'ATELIER_HOST_IP',
  ROOT: null, // derived from the checkout and the mode
}

function envFile(mode) {
  if (mode === 'example') return path.join(ROOT, 'deploy/local.env.example')
  const file = process.env.ATELIER_LOCAL_ENV || path.join(ROOT, 'deploy/local.env')
  if (!existsSync(file)) {
    console.error(`缺部署本地配置 ${file}`)
    console.error('从 deploy/local.env.example 复制一份，按里面的说明填好再跑')
    process.exit(1)
  }
  return file
}

function expand(value, vars) {
  const lookup = (name) => (name === 'HOME' ? os.homedir() : vars.get(name) ?? '')
  let text = value
  for (let i = 0; i < 5 && text.includes('$'); i += 1) {
    const next = text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, a, b) => lookup(a ?? b))
    if (next === text) break
    text = next
  }
  if (text === '~') return os.homedir()
  if (text.startsWith('~/')) return path.join(os.homedir(), text.slice(2))
  return text
}

function loadEnv(mode) {
  const vars = new Map()
  const lines = readFileSync(envFile(mode), 'utf8').split('\n')
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) {
      console.error(`不是 KEY=VALUE：${line}`)
      process.exit(1)
    }
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    vars.set(line.slice(0, eq).trim(), expand(value, vars))
  }
  return vars
}

function render(kind, template) {
  const mode = kind === 'example' ? 'example' : 'real'
  const vars = loadEnv(mode)
  const values = new Map()
  const missing = []
  for (const [token, key] of Object.entries(TOKENS)) {
    if (key === null) continue
    const value = vars.get(key)
    if (!value) missing.push(key)
    else values.set(token, value)
  }
  if (missing.length > 0) {
    console.error(`${envFile(mode)} 里缺：${[...new Set(missing)].join('、')}`)
    process.exit(1)
  }
  const domain = values.get('DOMAIN')
  values.set('DOMAIN_PATTERN', `*.${domain}`)
  values.set('DOMAIN_SUFFIX', `.${domain}`)
  values.set('ROOT', kind === 'example' ? '%h/atelier' : ROOT.replace(os.homedir(), '%h'))
  const port = (key, fallback) => {
    const raw = vars.get(key) || String(fallback)
    const value = Number(raw)
    if (!Number.isInteger(value) || value < 1 || value > 65_535) {
      console.error(`${envFile(mode)} 的 ${key} 不是端口：${raw}`)
      process.exit(1)
    }
    return value
  }
  const appPort = port('ATELIER_FRP_REMOTE_PORT', 8888)
  const previewPort = port('ATELIER_FRP_PREVIEW_REMOTE_PORT', 8889)
  if (appPort === previewPort) {
    console.error('主站和预览的公网端口不能相同')
    process.exit(1)
  }
  const suffix = (value) => (value === 443 ? '' : `:${value}`)
  values.set('FRP_TLS_REMOTE_PORT', String(appPort))
  values.set('FRP_PREVIEW_REMOTE_PORT', String(previewPort))
  values.set('PUBLIC_PORT_SUFFIX', suffix(appPort))
  values.set('PREVIEW_PORT_SUFFIX', suffix(previewPort))
  values.set('APP_PUBLIC_ORIGIN', `https://${values.get('APP_HOST')}${suffix(appPort)}`)
  values.set('APP_SERVER_NAMES', [...new Set([values.get('APP_HOST'), values.get('APP_SHORT_HOST')])].join(' '))
  values.set('APP_SHORT_PUBLIC_ORIGIN', values.get('APP_SHORT_HOST') === values.get('APP_HOST') ? 'https://short.invalid' : `https://${values.get('APP_SHORT_HOST')}${suffix(appPort)}`)
  values.set('PREVIEW_PUBLIC_ORIGIN', `https://${values.get('PREVIEW_HOST')}${suffix(previewPort)}`)
  values.set('PREVIEW_SERVER_NAME', values.get('PREVIEW_HOST') === values.get('APP_HOST') ? 'preview.invalid' : values.get('PREVIEW_HOST'))

  const text = readFileSync(path.join(ROOT, 'deploy/template', template), 'utf8')
  if (PLAIN.has(template)) return text
  const out = text.replace(/@@([A-Z_]+)@@/g, (whole, token) => {
    const value = values.get(token)
    if (value === undefined) {
      console.error(`${template}: 未知占位符 ${whole}`)
      process.exit(1)
    }
    return value
  })
  if (out.includes('@@')) {
    console.error(`${template}: 渲染后还剩占位符`)
    process.exit(1)
  }
  return out
}

function write(dest, kind) {
  for (const template of TEMPLATES) {
    const file = path.join(dest, template)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, render(kind, template), { mode: 0o644 })
  }
  console.log(`rendered ${TEMPLATES.length} files into ${dest}`)
}

function check() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'render-deploy-'))
  try {
    write(dir, 'example')
    let bad = 0
    for (const template of TEMPLATES) {
      const want = readFileSync(path.join(dir, template), 'utf8')
      const have = readFileSync(path.join(ROOT, 'deploy', template), 'utf8')
      if (want !== have) {
        console.error(`deploy/${template} 和模板/示例不一致；用 --example 重新渲染`)
        bad = 1
      }
    }
    if (bad) process.exit(1)
    console.log('deploy/ example files match the templates')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const args = process.argv.slice(2)
if (args[0] === 'check') {
  check()
} else {
  const kind = args[0] === '--example' ? 'example' : 'real'
  const dest = args[kind === 'example' ? 1 : 0]
  if (!dest) {
    console.error('用法：render-deploy.mjs [--example] <目标目录> | check')
    process.exit(2)
  }
  write(path.resolve(dest), kind)
}
