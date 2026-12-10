/* Web Push handlers imported by the generated service worker. */
self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let data = {}
      try {
        data = event.data ? event.data.json() : {}
      } catch {
        data = { body: event.data ? event.data.text() : '' }
      }
      await self.registration.showNotification(data.title || '噜噜', {
        body: data.body || '',
        icon: '/icon-192.png',
        badge: '/favicon-32.png',
        tag: data.tag || undefined,
        data: { url: data.url || '/notifications' },
      })
    })(),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = event.notification.data?.url || '/notifications'
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue
        await client.focus()
        client.postMessage({ type: 'push-open', url: target })
        return
      }
      await self.clients.openWindow(target)
    })(),
  )
})
