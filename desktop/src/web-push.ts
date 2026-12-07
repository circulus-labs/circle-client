// Web Push for the web app (Settings → 通知): the gateway sends due reminders and mail alerts to the
// browser's push service, and public/sw.js shows them, so they arrive with no Circle page open.
//
// - The service worker is registered at start; that asks nothing. Permission is asked only when
//   the person presses 开启通知 (enable), from that click.
// - iPhone and iPad have Web Push only in a web app added to the home screen (iOS 16.4+), which
//   has storage of its own: it is paired there, and notifications are turned on there.
// - The subscription can change under us (the browser renews it, the server dropped a dead one,
//   or this browser paired again as a new device). Each time the page connects it is registered
//   again if the browser still has one and permission is granted; that needs no click.
import type { PushInfo } from '@circle/client-core'
import type { PushControl, PushState } from './bridge'
import type { PushServer } from './shell-common'

const SW_URL = './sw.js'

/** iPhone or iPad (iPadOS says it is a Mac, but has touch). */
export const isIOS = (): boolean => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

/** Opened from the home screen, not in a browser tab. */
export const isStandalone = (): boolean =>
  matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true

const hasPush = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined'

/** Registers the service worker (no prompt). Undefined where there is none (insecure page, old browser). */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration> | undefined {
  if (!('serviceWorker' in navigator) || !globalThis.isSecureContext) return undefined
  const registering = navigator.serviceWorker.register(SW_URL, { scope: './' }).then(() => navigator.serviceWorker.ready)
  registering.catch(error => console.warn('Circle: service worker', error))
  return registering
}

/** The VAPID key as the bytes `applicationServerKey` takes. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(base64url.length / 4) * 4, '=')
  return Uint8Array.from(atob(base64), c => c.charCodeAt(0))
}

function sameKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const current = subscription.options?.applicationServerKey
  if (!current) return true
  const bytes = new Uint8Array(current)
  return bytes.length === key.length && bytes.every((b, i) => b === key[i])
}

function subscriptionJson(subscription: PushSubscription): { endpoint: string; keys: { p256dh: string; auth: string } } {
  const json = subscription.toJSON()
  return { endpoint: json.endpoint ?? subscription.endpoint, keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' } }
}

export function webPush(server: PushServer, registration: Promise<ServiceWorkerRegistration> | undefined): PushControl {
  // Kept from state() so enable() can call subscribe() straight from the click: Safari asks for
  // permission only from a user gesture, and an await before it may lose the gesture.
  let ready: ServiceWorkerRegistration | undefined
  let info: PushInfo | undefined
  void registration?.then(r => (ready = r)).catch(() => {})

  const unsupported = (): PushState | undefined => {
    if (!globalThis.isSecureContext) return { kind: 'unsupported', reason: 'insecure' }
    if (isIOS() && !isStandalone()) return { kind: 'unsupported', reason: 'ios-home-screen' }
    if (!hasPush() || !registration) return { kind: 'unsupported', reason: 'browser' }
    if (!server.features().includes('push')) return { kind: 'unsupported', reason: 'server' }
    return undefined
  }

  /** Where things stand; registers the browser's subscription again if the server lost it. */
  const state = async (): Promise<PushState> => {
    const no = unsupported()
    if (no) return no
    if (Notification.permission === 'denied') return { kind: 'denied' }
    ready = await registration!
    const [subscription, fresh] = await Promise.all([ready.pushManager.getSubscription(), server.info()])
    info = fresh
    if (!subscription || Notification.permission !== 'granted') return { kind: 'off' }
    // Made for another server's key (paired with another agent since): only a click may replace it.
    if (!sameKey(subscription, keyBytes(fresh.publicKey))) return { kind: 'off' }
    if (fresh.subscription?.endpoint !== subscription.endpoint) info = await server.subscribe(subscriptionJson(subscription))
    return { kind: 'on' }
  }

  const enable = async (): Promise<PushState> => {
    const no = unsupported()
    if (no) return no
    const reg = ready ?? (await registration!)
    const key = keyBytes((info ?? (await server.info())).publicKey)
    let subscription = await reg.pushManager.getSubscription()
    if (subscription && !sameKey(subscription, key)) {
      await subscription.unsubscribe().catch(() => false)
      subscription = null
    }
    try {
      // Asks for permission when it has not been given yet.
      subscription ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
    } catch (error) {
      if (Notification.permission === 'denied') return { kind: 'denied' }
      if (Notification.permission === 'default') return { kind: 'off' }
      throw new Error(`浏览器没能开启推送：${(error as Error).message}`)
    }
    info = await server.subscribe(subscriptionJson(subscription))
    return { kind: 'on' }
  }

  const disable = async (): Promise<PushState> => {
    info = await server.unsubscribe()
    const subscription = await (ready ?? (await registration))?.pushManager.getSubscription()
    await subscription?.unsubscribe().catch(() => false)
    return state()
  }

  // Each time the page connects: keep the server's copy of this browser's subscription current.
  const sync = () => {
    if (!server.connected() || unsupported() || Notification.permission !== 'granted') return
    void state().catch(error => console.warn('Circle: push', error))
  }
  server.onConnected(sync)
  server.onFeatures(sync)

  return { state, enable, disable, test: () => server.test() }
}

/**
 * Shows a notification from the page: through the service worker where there is one (Android
 * Chrome shows page notifications only that way), with a tag so Web Push's copy replaces it.
 * Never asks for permission: that is the 开启通知 button's job.
 */
export async function pageNotify(registration: Promise<ServiceWorkerRegistration> | undefined, body: string, tag?: string): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  const options: NotificationOptions = { body, ...(tag ? { tag } : {}), icon: './icon-192.png', lang: 'zh-CN' }
  const reg = await registration?.catch(() => undefined)
  if (reg) return reg.showNotification('Circle', options)
  try {
    new Notification('Circle', options)
  } catch {
    // a browser that shows notifications only through a service worker, and has none here
  }
}
