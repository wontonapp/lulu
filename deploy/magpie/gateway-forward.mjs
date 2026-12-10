// The gateway is on an internal network (no bypass around the proxies), so
// publish its API on host loopback from here. Re-resolves the container IP on
// every start because recreating the container can move it.
import { execFileSync } from 'node:child_process'
import { createServer, connect } from 'node:net'

const container = process.env.MAGPIE_GATEWAY_CONTAINER
const port = Number(process.env.MAGPIE_GATEWAY_PORT ?? 3437)
if (!container) throw new Error('MAGPIE_GATEWAY_CONTAINER missing')
const network = `${container}-egress`
const format = `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`
const ip = process.env.MAGPIE_GATEWAY_IP || execFileSync('docker', ['inspect', '-f', format, container], { encoding: 'utf8' }).trim()
if (ip === '') throw new Error(`no address for ${container} on ${network}`)

createServer((socket) => {
  const upstream = connect(3425, ip)
  upstream.on('connect', () => {
    socket.pipe(upstream)
    upstream.pipe(socket)
  })
  upstream.on('error', () => socket.destroy())
  upstream.on('close', () => socket.destroy())
  socket.on('error', () => upstream.destroy())
  socket.on('close', () => upstream.destroy())
}).listen(port, '127.0.0.1')
