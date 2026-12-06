#!/usr/bin/env node
// Screenshot-only iLink stand-in. Test code, never imported by the API.
//   node scripts/fake-ilink.mjs 3199
//   curl -X POST localhost:3199/__control -d '{"status":"confirmed"}'
import { createServer } from 'node:http'

const port = Number(process.argv[2] ?? 3199)
let status = 'wait'
let updatesFail = false
let seq = 0

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://fake')
  const json = (body) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }
  if (url.pathname === '/__control') {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
      if (typeof body.status === 'string') status = body.status
      if (typeof body.updatesFail === 'boolean') updatesFail = body.updatesFail
      json({ ok: true })
    })
    return
  }
  if (url.pathname.endsWith('/ilink/bot/get_bot_qrcode')) {
    seq += 1
    json({ ret: 0, qrcode: `shot-${seq}`, qrcode_img_content: `https://weixin.example/q/shot-${seq}` })
    return
  }
  if (url.pathname.endsWith('/ilink/bot/get_qrcode_status')) {
    if (status === 'confirmed') {
      json({
        status,
        bot_token: 'shot-token-abcd',
        ilink_bot_id: 'shot-bot@im.bot',
        ilink_user_id: 'shot-owner-9f3a@im.wechat',
        baseurl: `http://127.0.0.1:${port}`,
      })
      return
    }
    json({ status })
    return
  }
  if (url.pathname.endsWith('/ilink/bot/getupdates')) {
    if (updatesFail) {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ret: 1, errmsg: 'boom' }))
      return
    }
    json({ ret: 0, msgs: [], get_updates_buf: `c-${seq}`, longpolling_timeout_ms: 1000 })
    return
  }
  if (url.pathname.endsWith('/ilink/bot/msg/notifystart') || url.pathname.endsWith('/ilink/bot/msg/notifystop')) {
    json({ ret: 0 })
    return
  }
  if (url.pathname.endsWith('/ilink/bot/getconfig')) {
    json({ ret: 0, typing_ticket: 'ticket' })
    return
  }
  if (url.pathname.endsWith('/ilink/bot/sendtyping')) {
    json({ ret: 0 })
    return
  }
  if (url.pathname.endsWith('/ilink/bot/sendmessage')) {
    json({ ret: 0 })
    return
  }
  response.writeHead(404).end()
}).listen(port, '127.0.0.1', () => console.log(`fake iLink on ${port}`))
