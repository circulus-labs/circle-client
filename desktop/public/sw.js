// Circle web app's service worker (registered by src/web-push.ts). It shows the gateway's Web Push
// messages (due reminders, mail alerts: see PushPayload in circle-gateway's protocol) as system
// notifications, with no Circle page open, and brings Circle up when one is clicked. It keeps no
// cache and handles no requests.
'use strict'

// Safari revokes a subscription whose pushes show nothing; elsewhere a push may stay quiet while
// a Circle page is open and focused (the page shows it in place). A test from 设置 → 通知 is
// always shown: the person pressed the button on that very page.
const webkit = /Safari\//.test(navigator.userAgent) && !/Chrome\/|Chromium\/|Android/.test(navigator.userAgent)

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('push', event => {
  event.waitUntil(
    (async () => {
      let message = {}
      try {
        message = event.data ? event.data.json() : {}
      } catch {
        // not JSON: show the generic notification below
      }
      const text = value => (typeof value === 'string' ? value.slice(0, 200) : '')
      const title = text(message.title) || 'Circle'
      const body = text(message.body) || (message.title ? '' : '有新的提醒')
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const focused = windows.some(w => w.focused && w.visibilityState === 'visible')
      if (focused && !webkit && message.kind !== 'test') return
      await self.registration.showNotification(title, {
        body,
        tag: text(message.tag) || undefined,
        icon: 'icon-192.png',
        lang: 'zh-CN',
        timestamp: typeof message.sentAt === 'number' ? message.sentAt : Date.now(),
        data: { kind: text(message.kind) },
      })
    })(),
  )
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(
    (async () => {
      const scope = self.registration.scope
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const open = windows.find(w => w.url.startsWith(scope))
      if (open) return open.focus()
      return self.clients.openWindow(scope)
    })(),
  )
})
