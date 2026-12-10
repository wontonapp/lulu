// the image node's image service listens on host loopback only; this copies it to the
// docker bridge so the gateway (and the system proxy) can reach it there.
import { createServer, connect } from 'node:net'

const port = Number(process.env.MAGPIE_IMAGE_PORT ?? 18190)
const bind = process.env.MAGPIE_IMAGE_BIND ?? '172.17.0.1'

createServer((socket) => {
  const upstream = connect(port, '127.0.0.1')
  upstream.on('connect', () => {
    socket.pipe(upstream)
    upstream.pipe(socket)
  })
  upstream.on('error', () => socket.destroy())
  upstream.on('close', () => socket.destroy())
  socket.on('error', () => upstream.destroy())
  socket.on('close', () => upstream.destroy())
}).listen(port, bind)
