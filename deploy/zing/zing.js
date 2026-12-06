// Injected by the preview gate into every page it serves. The shell opens the
// page with `?__zing=<nonce>` and answers messages from this exact frame.
(() => {
  const nonce = new URLSearchParams(location.search).get('__zing')
  const parentOrigin = (() => {
    try {
      return new URL(document.referrer).origin
    } catch {
      return '*'
    }
  })()
  let seq = 0
  const waiting = new Map()

  function call(op, fields, timeout = 5_000) {
    if (!nonce || window.parent === window) return Promise.resolve({ ok: false, error: { code: 'no_shell' } })
    const id = `${Date.now().toString(36)}-${++seq}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(id)
        resolve({ ok: false, error: { code: 'timeout' } })
      }, timeout)
      waiting.set(id, (message) => {
        clearTimeout(timer)
        resolve(message)
      })
      window.parent.postMessage({ __zing: 1, nonce, id, op, ...fields }, parentOrigin)
    })
  }

  addEventListener('message', (event) => {
    if (event.source !== window.parent) return
    const message = event.data
    if (!message || message.__zing !== 1 || message.nonce !== nonce || !message.id) return
    const settle = waiting.get(message.id)
    if (settle) {
      waiting.delete(message.id)
      settle(message)
    }
  })

  const storage = () => ({
    async get(scope, key) {
      const answer = await call('kv', { method: 'get', scope, key })
      return answer.ok ? answer.value : null
    },
    async set(scope, key, value) {
      const answer = await call('kv', { method: 'set', scope, key, value })
      if (!answer.ok) throw new Error(answer.error?.message ?? '存不进去')
      return answer.value
    },
    async delete(scope, key) {
      const answer = await call('kv', { method: 'delete', scope, key })
      if (!answer.ok) throw new Error(answer.error?.message ?? '删不掉')
    },
    async list(scope, prefix = '') {
      const answer = await call('kv', { method: 'list', scope, prefix })
      return answer.ok ? answer.value : []
    },
  })

  const model = () => ({
    async ask(input, options = {}) {
      const answer = await call('model', { input, system: options.system }, 120_000)
      if (!answer.ok) throw new Error(answer.error?.message ?? '模型没回答')
      return answer.value
    },
  })

  window.zing = {
    async use(name) {
      const answer = await call('use', { name }, 1_500)
      if (!answer.ok) return null
      if (name === 'storage') return storage()
      if (name === 'model') return model()
      return {}
    },
  }
})()
