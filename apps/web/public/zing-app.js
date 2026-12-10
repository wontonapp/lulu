// Official-app client for the Lulu shell. Load it from the Lulu origin:
//   <script src="https://lulu.example.com/zing-app.js"></script>
// The shell opens the app with `?__zing=<nonce>`; every call carries that nonce.
(() => {
  const nonce = new URLSearchParams(location.search).get('__zing')
  const parentOrigin = (() => {
    try {
      return document.referrer ? new URL(document.referrer).origin : '*'
    } catch {
      return '*'
    }
  })()
  const listeners = new Set()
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
    if (!message || message.__zing !== 1 || message.nonce !== nonce) return
    if (message.id) {
      const settle = waiting.get(message.id)
      if (settle) {
        waiting.delete(message.id)
        settle(message)
      }
      return
    }
    if (message.op === 'theme' && message.method === 'change') {
      for (const listener of listeners) listener(message.value.scheme)
    }
  })

  const auth = () => ({
    /** Resolves to `{ token, expiresAt }`; call again when it is nearly expired. */
    async getToken() {
      const answer = await call('auth', { method: 'token' }, 15_000)
      if (!answer.ok) throw new Error(answer.error?.message ?? '拿不到应用令牌')
      return answer.value
    },
  })

  const theme = async () => {
    const answer = await call('theme', { method: 'get' }, 1_500)
    return {
      scheme: answer.ok ? answer.value.scheme : 'light',
      /** Calls `listener(scheme)` whenever Lulu's theme changes; returns an unsubscribe. */
      onChange(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
  }

  window.zing = {
    async use(name) {
      const answer = await call('use', { name }, 1_500)
      if (!answer.ok) return null
      if (name === 'auth') return auth()
      if (name === 'theme') return theme()
      return {}
    },
  }
})()
