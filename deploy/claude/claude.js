// Injected by the preview gate into every page it serves. The shell opens the
// page with `?__claude=<nonce>` and answers messages from this exact frame.
// `window.claude.use(name)` resolves a namespace, or null when the capability
// is undeclared, the viewer is denied, or nothing serves it.
(() => {
  'use strict'
  const nonce = new URLSearchParams(location.search).get('__claude')
  const shellOrigin = (() => {
    try {
      return new URL(document.referrer).origin
    } catch {
      return '*'
    }
  })()
  const framed = Boolean(nonce) && window.parent !== window
  let seq = 0
  const waiting = new Map()
  const subs = new Map()
  let sampleSeq = 0
  const pageVer = Number(new URLSearchParams(location.search).get('__claude_ver') || '0')

  function call(op, fields = {}, timeout = 130_000) {
    if (!framed) return Promise.resolve({ ok: false, error: { code: 'no_shell', message: '不在噜噜里' } })
    const id = `${Date.now().toString(36)}-${++seq}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(id)
        resolve({ ok: false, error: { code: 'timeout', message: '噜噜没回应' } })
      }, timeout)
      waiting.set(id, (message) => {
        clearTimeout(timer)
        resolve(message)
      })
      window.parent.postMessage({ __claude: 1, nonce, id, op, ...fields }, shellOrigin)
    })
  }

  function invoke(cap, method, args) {
    return call('call', { cap, method, args }).then((answer) => {
      if (answer.ok) return answer.value
      throw answer.error || { code: 'internal', message: '出错了' }
    })
  }

  addEventListener('message', (event) => {
    if (event.source !== window.parent) return
    const message = event.data
    if (!message || message.__claude !== 1 || message.nonce !== nonce) return
    if (message.event === 'progress') {
      waiting.get(message.id)?.(message)
      return
    }
    if (message.event === 'db') {
      subs.get(message.sub)?.(message)
      return
    }
    if (!message.id) return
    const settle = waiting.get(message.id)
    if (!settle) return
    waiting.delete(message.id)
    settle(message)
  })

  const freeze = (value) => {
    if (Array.isArray(value)) return Object.freeze(value.map(freeze))
    if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) value[key] = freeze(value[key])
      return Object.freeze(value)
    }
    return value
  }

  const SEGMENT = /^[A-Za-z0-9_\-.~:@+]+$/
  const segsOf = (path, kind) => {
    const segs = String(path).replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
    if (segs.length === 0 || segs.some((seg) => !SEGMENT.test(seg) || seg === '.' || seg === '..')) throw new TypeError(`${kind} 路径不合法：${path}`)
    if (kind === 'doc' ? segs.length % 2 !== 0 : segs.length % 2 !== 1) throw new TypeError(`${kind} 路径段数不对：${path}`)
    return segs
  }
  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
  const META = Object.freeze({ fromCache: false, hasPendingWrites: false })
  const fieldOf = (data, field) => field.split('.').reduce((value, part) => (value && typeof value === 'object' ? value[part] : undefined), data)
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

  const docSnap = (ref, data) => {
    const value = data === undefined ? undefined : freeze(data)
    return Object.freeze({
      id: ref.id,
      ref,
      exists: data !== undefined,
      metadata: META,
      data: () => value,
      get: (field) => fieldOf(value, field),
    })
  }

  function observer(next, error) {
    const handler = typeof next === 'function' ? next : next && next.next
    if (typeof handler !== 'function') throw new TypeError('onSnapshot 要回调')
    const onError = (next && typeof next === 'object' && next.error) || error || ((reason) => { throw reason })
    return { next: handler.bind(next), error: onError.bind(next) }
  }

  function querySnapshot(path, rows, previous) {
    const old = new Map((previous || []).map((doc) => [doc.id, doc]))
    const docs = Object.freeze(rows.map(({ id, data }) => {
      const doc = old.get(id)
      return doc && same(data, doc.data()) ? doc : docSnap(docRef(`${path}/${id}`), data)
    }))
    const retained = new Set(docs.map((doc) => doc.id))
    const order = previous ? previous.map((doc) => doc.id) : []
    const changes = []
    for (let i = order.length - 1; i >= 0; i--) {
      const id = order[i]
      if (retained.has(id)) continue
      changes.push(Object.freeze({ type: 'removed', doc: old.get(id), oldIndex: i, newIndex: -1 }))
      order.splice(i, 1)
    }
    docs.forEach((doc, newIndex) => {
      const oldIndex = order[newIndex] === doc.id ? newIndex : order.indexOf(doc.id, newIndex)
      if (oldIndex === newIndex && old.get(doc.id) === doc) return
      if (oldIndex >= 0) order.splice(oldIndex, 1)
      order.splice(newIndex, 0, doc.id)
      changes.push(Object.freeze({ type: oldIndex === -1 ? 'added' : 'modified', doc, oldIndex, newIndex }))
    })
    return Object.freeze({
      docs,
      size: docs.length,
      empty: docs.length === 0,
      metadata: META,
      forEach: (fn, thisArg) => docs.forEach(fn, thisArg),
      docChanges: () => Object.freeze(changes),
    })
  }

  function subscribe(kind, path, spec, onData, onError) {
    const sub = `s${++seq}`
    let active = true
    let generation = 0
    let previous = null
    const stop = () => {
      if (!active) return
      active = false
      if (subs.delete(sub)) void invoke('db', 'unsubscribe', { sub }).catch(() => {})
    }
    const fail = (error) => {
      if (!active) return
      stop()
      onError(error)
    }
    if (subs.size >= 64) {
      queueMicrotask(() => fail({ code: 'resource_exhausted', message: '一个网页最多 64 个实时订阅' }))
      return stop
    }
    subs.set(sub, (message) => {
      if (message.error) return fail(message.error)
      if (kind === 'doc') return onData(message)
      const rows = Array.isArray(message.docs) ? message.docs : []
      const snap = querySnapshot(path, rows, previous)
      const first = previous === null
      previous = snap.docs
      if (first || snap.docChanges().length) onData(snap)
    })
    const start = () => {
      const current = ++generation
      invoke('db', 'subscribe', { sub, kind, path, spec }).catch((error) => {
        if (current === generation) fail(error)
      })
    }
    start()
    return stop
  }

  function docRef(path) {
    const segs = segsOf(path, 'doc')
    const full = segs.join('/')
    const ref = {
      id: segs[segs.length - 1],
      path: full,
      get parent() {
        return collectionRef(segs.slice(0, -1).join('/'))
      },
      collection: (name) => collectionRef(`${full}/${name}`),
      get: () => invoke('db', 'get', { path: full }).then((answer) => docSnap(ref, answer && answer.exists ? answer.data : undefined)),
      set: (data) => invoke('db', 'set', { path: full, data: clone(data) }).then(() => undefined),
      update: (data) => invoke('db', 'update', { path: full, data: clone(data) }).then(() => undefined),
      delete: () => invoke('db', 'delete', { path: full }).then(() => undefined),
      acquire: (options = {}) => invoke('db', 'acquire', { path: full, holder: options.holder || holderId(), ttlMs: options.ttlMs, data: options.data }),
      onSnapshot: (next, error) => {
        const o = observer(next, error)
        let previous
        return subscribe('doc', full, null, (message) => {
          const data = message.exists ? message.data : undefined
          if (previous && same(previous.data(), data)) return
          previous = docSnap(ref, data)
          o.next(previous)
        }, o.error)
      },
    }
    return ref
  }

  function query(path, spec) {
    return {
      where: (field, op, value) => {
        if (!['==', '!=', '<', '<=', '>', '>=', 'in', 'not-in', 'array-contains'].includes(op)) throw new TypeError(`不认识的 where 操作 ${op}`)
        return query(path, { ...spec, where: (spec.where || []).concat([{ field: String(field), op, value: clone(value) }]) })
      },
      orderBy: (field, dir) => {
        if (spec.orderBy) throw new TypeError('orderBy 只能一次')
        return query(path, { ...spec, orderBy: { field: String(field), dir: dir === 'desc' ? 'desc' : 'asc' } })
      },
      limit: (count) => {
        if (!Number.isInteger(count) || count < 1 || count > 1_000) throw new TypeError('limit 要 1–1000')
        return query(path, { ...spec, limit: count })
      },
      get: () => invoke('db', 'query', { path, spec }).then((answer) => querySnapshot(path, (answer && answer.docs) || [], null)),
      onSnapshot: (next, error) => {
        const o = observer(next, error)
        return subscribe('query', path, spec, o.next, o.error)
      },
    }
  }

  function collectionRef(path) {
    const segs = segsOf(path, 'collection')
    const full = segs.join('/')
    const ref = query(full, {})
    Object.defineProperty(ref, 'id', { get: () => segs[segs.length - 1] })
    Object.defineProperty(ref, 'path', { get: () => full })
    Object.defineProperty(ref, 'parent', { get: () => (segs.length > 1 ? docRef(segs.slice(0, -1).join('/')) : null) })
    ref.doc = (id) => {
      const key = id === undefined ? Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) => (byte % 36).toString(36)).join('') : id
      if (typeof key !== 'string' || !SEGMENT.test(key)) throw new TypeError('文档 id 要一个路径段')
      return docRef(`${full}/${key}`)
    }
    ref.add = (data) => invoke('db', 'add', { path: full, data: clone(data) }).then((answer) => docRef(answer.path))
    return ref
  }

  const emitDb = { collection: (path) => collectionRef(path), doc: (path) => docRef(path) }

  let holder
  const holderId = () => (holder ||= `tab-${Math.random().toString(36).slice(2, 10)}`)
  const user = {
    id: () => invoke('user', 'id').catch(() => null),
    me: () => invoke('user', 'me').catch(() => ({ id: null, name: '', avatarUrl: null, color: '#c7c9d1', email: null, isOwner: false, canEdit: false })),
    isOwner: () => invoke('user', 'isOwner').catch(() => false),
    canEdit: () => invoke('user', 'canEdit').catch(() => false),
    can: (capability) => invoke('user', 'can', { capability: String(capability) }).catch(() => null),
    name: () => invoke('user', 'name').catch(() => ''),
    avatarUrl: () => invoke('user', 'avatarUrl').catch(() => null),
    email: () => invoke('user', 'email').catch(() => null),
    profiles: (ids, options) => invoke('user', 'profiles', { ids: Array.isArray(ids) ? ids : [ids], roles: options && options.roles === true }).catch(() => ({})),
    search: (q) => invoke('user', 'search', { q: String(q ?? '') }).catch(() => []),
  }

  let version = pageVer
  const artifact = {
    get id() {
      return new URLSearchParams(location.search).get('__claude_page') || ''
    },
    publish: (html) => {
      if (typeof html !== 'string') return Promise.reject({ code: 'invalid_content', message: 'publish() 要 HTML 字符串' })
      return invoke('artifact', 'publish', { html, version }).then((answer) => {
        if (answer && answer.version) version = answer.version
        return answer
      })
    },
  }

  const bytesToB64 = (bytes) => {
    let out = ''
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)))
    return btoa(out)
  }

  const assets = {
    upload: (blob, options = {}) => {
      if (!(blob instanceof Blob)) return Promise.reject({ code: 'invalid_request', message: 'upload() 要 Blob' })
      return blob.arrayBuffer()
        .then((buffer) => invoke('assets', 'upload', { data: bytesToB64(new Uint8Array(buffer)), type: options.type || blob.type, name: options.name || blob.name }))
    },
    list: () => invoke('assets', 'list'),
    delete: (ref) => invoke('assets', 'delete', { ref: typeof ref === 'object' && ref ? ref.id || ref.url : ref }),
  }

  const downloads = {
    save: (options = {}) => {
      const filename = typeof options.filename === 'string' ? options.filename : ''
      const data = options.data
      const payload = data instanceof Blob
        ? data.arrayBuffer().then((buffer) => ({ kind: 'bytes', b64: bytesToB64(new Uint8Array(buffer)) }))
        : data instanceof ArrayBuffer
          ? Promise.resolve({ kind: 'bytes', b64: bytesToB64(new Uint8Array(data)) })
          : ArrayBuffer.isView(data)
            ? Promise.resolve({ kind: 'bytes', b64: bytesToB64(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)) })
            : Promise.resolve(typeof data === 'string' ? { kind: 'text', text: data } : { kind: 'json', value: data })
      return payload.then((payload) => invoke('downloads', 'save', { filename, request: options.request, ...payload }))
    },
  }

  const permissions = {
    state: (name) => (name === undefined ? invoke('permissions', 'state') : invoke('permissions', 'state', { name })),
    request: (names) => invoke('permissions', 'request', names === undefined ? {} : { names }),
    manage: () => invoke('permissions', 'manage').then(() => undefined),
  }

  function sampleCall(input, options, format) {
    const id = `a${++sampleSeq}-${Date.now().toString(36)}`
    const o = options || {}
    let text = ''
    let settled = false
    const onText = typeof o.onText === 'function' ? o.onText : null
    return new Promise((resolve, reject) => {
      let idleTimer
      const finish = (fn, value) => {
        if (settled) return
        settled = true
        waiting.delete(id)
        clearTimeout(idleTimer)
        clearTimeout(timer)
        if (o.signal) o.signal.removeEventListener('abort', abort)
        fn(value)
      }
      const abort = () => {
        void invoke('sample', 'cancel', { id }).catch(() => {})
        finish(reject, { code: 'cancelled', message: '取消了', ...(text ? { text } : {}) })
      }
      if (o.signal) {
        if (o.signal.aborted) return abort()
        o.signal.addEventListener('abort', abort, { once: true })
      }
      const timer = setTimeout(() => finish(reject, { code: 'upstream_error', message: '模型太久没回', ...(text ? { text } : {}) }), 330_000)
      const resetIdle = () => {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => finish(reject, { code: 'upstream_error', message: '模型断流了', ...(text ? { text } : {}) }), 120_000)
      }
      resetIdle()
      waiting.set(id, (message) => {
        resetIdle()
        if (message.event === 'progress' && typeof message.delta === 'string') {
          text += message.delta
          if (onText && message.text) onText({ text: message.text, delta: message.delta })
          return
        }
        if (message.ok) return finish(resolve, message.value)
        finish(reject, { ...(message.error || { code: 'upstream_error', message: '模型出错了' }), ...(text ? { text } : {}) })
      })
      window.parent.postMessage({ __claude: 1, nonce, id, op: 'sample', input, format, system: o.system }, shellOrigin)
    })
  }

  function sample(input, options) {
    return sampleCall(input, options, undefined)
  }
  sample.json = (input, options) => sampleCall(input, options, 'json').then((answer) => {
    const raw = answer.text
    if (answer.truncated) throw { code: 'invalid_json', message: '答案被截断', text: raw }
    let text = raw.trim()
    const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text)
    if (fence) text = fence[1].trim()
    else {
      const first = text.search(/[{[]/)
      const last = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'))
      if (first >= 0 && last > first) text = text.slice(first, last + 1)
    }
    try {
      return JSON.parse(text)
    } catch {
      throw { code: 'invalid_json', message: '模型没给出合法 JSON', text: raw }
    }
  })
  sample.limits = () => invoke('sample', 'limits')

  const network = {
    origins: () => invoke('network', 'origins').then((answer) => (Array.isArray(answer) ? answer : [])),
  }

  const namespaces = { db: emitDb, user, artifact, assets, downloads, permissions, sample, network, comments: {} }
  const slots = new Map()
  const frozenNamespaces = new Map()
  function use(name) {
    if (typeof name !== 'string') return Promise.resolve(null)
    const key = name === 'self' ? 'artifact' : name
    let slot = slots.get(key)
    if (!slot) {
      slot = call('use', { name: key }, 20_000).then((answer) => {
        if (!answer.ok) return null
        const cached = frozenNamespaces.get(key)
        if (cached) return cached
        const frozen = Object.freeze(namespaces[key] || {})
        frozenNamespaces.set(key, frozen)
        return frozen
      })
      slots.set(key, slot)
    }
    return slot
  }

  const api = { use }
  Object.defineProperty(window, 'claude', { value: Object.freeze(api), configurable: true, writable: false, enumerable: false })
})()
