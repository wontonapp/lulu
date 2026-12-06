// Thin client for `uv` and `pnpm` inside a sandbox: the install itself runs on
// the host through sandboxd so the shared cache can be reflinked into the target
// (gVisor has no FICLONE). Called from /opt/sandbox/bin/{uv,pnpm}.
import { request } from 'node:http'
import path from 'node:path'

const tool = path.basename(process.argv[1])
const body = JSON.stringify({ tool, cwd: process.cwd(), args: process.argv.slice(2) })

const fail = (message, code = 127) => {
  process.stderr.write(`${tool}: ${message}\n`)
  process.exit(code)
}

if (!process.env.ATELIER_INSTALL_URL) fail('装包功能暂停（安全修复中），镜像里预装的包照常 import')
const url = new URL(process.env.ATELIER_INSTALL_URL)

const call = request(
  {
    host: url.hostname,
    port: url.port,
    path: url.pathname,
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      'x-atelier-token': process.env.ATELIER_INSTALL_TOKEN ?? '',
    },
  },
  (response) => {
    const chunks = []
    response.on('data', (chunk) => chunks.push(chunk))
    response.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      const marker = text.lastIndexOf('@@EXIT@@ ')
      if (marker < 0) {
        process.stdout.write(text)
        fail('install broker closed without an exit code')
      }
      process.stdout.write(text.slice(0, marker))
      const code = Number(text.slice(marker + 9).trim())
      process.exit(Number.isFinite(code) ? code : 1)
    })
  },
)
call.on('error', (error) => fail(`cannot reach the install broker: ${error.message}`))
call.end(body)
