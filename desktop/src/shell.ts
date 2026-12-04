// The Tauri shell: runs @circle/client-core in the page and implements CircleBridge on top of
// it. Native pieces come from the Rust side (src-tauri): JSON files for configuration and the
// history cache, the OS keychain for the device credential, and the HTTP / WebSocket plugins,
// whose requests go out from Rust (no CORS, no mixed-content blocking, and the WebSocket can
// send `Authorization: Bearer` like the other native clients).
//
// What the page does with them (CircleBridge over @circle/client-core) is shared with the web app
// shell (web-shell.ts), in shell-common.ts.
import type { Platform } from '@circle/client-core'
import { addPluginListener, Channel, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { confirm, message as notice } from '@tauri-apps/plugin-dialog'
import { fetch as nativeFetch } from '@tauri-apps/plugin-http'
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'
import { openUrl } from '@tauri-apps/plugin-opener'
import NativeSocket, { type Message } from '@tauri-apps/plugin-websocket'
import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link'
import { Format, cancel, checkPermissions, requestPermissions, scan } from '@tauri-apps/plugin-barcode-scanner'
import type { CircleBridge, NativeTabs } from './bridge'
import { createBridge, type ChromeLinkEvent } from './shell-common'

interface AppInfo {
  platform: string
  version: string
  defaultAddress: string
  defaultDeviceName: string
  defaultCloudUrl: string
  hasBundledAgent: boolean
}

const store = (scope: 'kv' | 'cache') => ({
  get: async <T>(key: string) => ((await invoke<T | null>('store_get', { scope, key })) ?? undefined) as T | undefined,
  set: async <T>(key: string, value: T) => void (await invoke('store_set', { scope, key, value })),
  delete: async (key: string) => void (await invoke('store_delete', { scope, key })),
})

/** The plugin reports a connection that broke off (no closing handshake) as a bare error string, not as Close. */
const failed = (message: unknown): boolean => typeof message === 'string'

/**
 * The browser WebSocket shape core expects (readyState, onopen/onmessage/onclose/onerror,
 * send, close), over the native WebSocket plugin.
 */
class BridgedSocket {
  readyState = 0
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  private socket: NativeSocket | undefined
  private abandoned = false

  constructor(url: string, token: string) {
    NativeSocket.connect(url, { headers: { Authorization: `Bearer ${token}` } }).then(
      socket => {
        if (this.abandoned) return void socket.disconnect().catch(() => {})
        this.socket = socket
        this.readyState = 1
        socket.addListener((message: Message) => {
          if (failed(message)) this.finish(1006, String(message))
          else if (message.type === 'Text') this.onmessage?.({ data: message.data })
          else if (message.type === 'Close') this.finish(message.data?.code ?? 1006, message.data?.reason ?? '')
        })
        this.onopen?.({})
      },
      error => {
        // Handshake refused (e.g. 401) or nothing listening.
        this.onerror?.(error)
        this.finish(1006, String(error))
      },
    )
  }

  send(data: string): void {
    if (this.readyState === 1) void this.socket?.send(data).catch(() => this.finish(1006, 'send failed'))
  }

  close(code = 1000, reason = ''): void {
    if (!this.socket) this.abandoned = true
    else void this.socket.send({ type: 'Close', data: { code, reason } }).catch(() => {}).finally(() => this.socket?.disconnect().catch(() => {}))
    this.finish(code, reason)
  }

  private finish(code: number, reason: string): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({ code, reason })
  }
}

/**
 * A browser-style WebSocket for the end-to-end connection through a relay: binary frames and
 * subprotocols over the native WebSocket plugin. Two differences from BridgedSocket:
 * - The listener is attached before connecting. WebSocket.connect() only lets you add one after
 *   the connection is up, and the relay speaks first ("agent online"), so that message could be lost.
 * - Sends are chained: Noise frames must arrive in order, and separate plugin calls might not.
 */
class NativeRelaySocket {
  binaryType = 'arraybuffer'
  readyState = 0
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  private socket: NativeSocket | undefined
  private abandoned = false
  /** Sends wait for the connection: the relay's first message can arrive (and be answered) before connect() resolves. */
  private chain: Promise<void>
  private connected!: () => void

  constructor(url: string, protocols: string[] = []) {
    this.chain = new Promise<void>(resolve => (this.connected = resolve))
    const listeners = new Set<(message: Message) => void>()
    listeners.add(message => {
      if (failed(message)) this.finish(1006, String(message))
      else if (message.type === 'Text') this.onmessage?.({ data: message.data })
      else if (message.type === 'Binary') this.onmessage?.({ data: Uint8Array.from(message.data).buffer })
      else if (message.type === 'Close') this.finish(message.data?.code ?? 1006, message.data?.reason ?? '')
    })
    const onMessage = new Channel<Message>()
    onMessage.onmessage = message => listeners.forEach(listener => listener(message))
    const headers: [string, string][] = protocols.length > 0 ? [['Sec-WebSocket-Protocol', protocols.join(', ')]] : []
    invoke<number>('plugin:websocket|connect', { url, onMessage, config: { headers } }).then(
      id => {
        const socket = new NativeSocket(id, listeners)
        if (this.abandoned) return void socket.disconnect().catch(() => {})
        this.socket = socket
        this.readyState = 1
        this.connected()
        this.onopen?.({})
      },
      error => {
        this.onerror?.(error)
        this.finish(1006, String(error))
      },
    )
  }

  send(data: Uint8Array | string): void {
    if (this.readyState > 1) return
    const message: Message | string = typeof data === 'string' ? data : { type: 'Binary', data: Array.from(data) }
    this.chain = this.chain.then(() => this.socket!.send(message)).catch(() => this.finish(1006, 'send failed'))
  }

  close(code = 1000, reason = ''): void {
    const socket = this.socket
    if (!socket) this.abandoned = true
    else this.chain = this.chain.then(() => socket.send({ type: 'Close', data: { code, reason } })).catch(() => {}).finally(() => void socket.disconnect().catch(() => {}))
    this.finish(code, reason)
  }

  private finish(code: number, reason: string): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({ code, reason })
  }
}

export async function createShell(): Promise<CircleBridge> {
  const info = await invoke<AppInfo>('app_info')
  const platform: Platform = {
    kv: store('kv'),
    cache: store('cache'),
    secrets: {
      get: async key => (await invoke<string | null>('secret_get', { key })) ?? undefined,
      set: async (key, value) => void (await invoke('secret_set', { key, value })),
      delete: async key => void (await invoke('secret_delete', { key })),
    },
    openSocket: (url, token) => new BridgedSocket(url, token) as unknown as WebSocket,
    fetch: nativeFetch as typeof fetch,
    relaySocket: NativeRelaySocket,
    client: { name: 'circle-desktop', version: info.version, platform: info.platform === 'macos' ? 'macos' : info.platform },
  }
  const mobile = info.platform === 'ios' || info.platform === 'android'
  let mayNotify: boolean | undefined
  return createBridge({
    info,
    platform,
    notify: async body => {
      mayNotify ??= (await isPermissionGranted()) || (await requestPermission()) === 'granted'
      if (mayNotify) sendNotification({ title: 'Circle', body })
    },
    setBadge: count => void invoke('set_badge', { count }).catch(() => {}),
    openUrl: url => openUrl(url),
    saveFile: (data, name) => invoke<boolean>('save_attachment', new Uint8Array(data), { headers: { 'x-name': encodeURIComponent(name) } }),
    nativeTabs: info.platform === 'ios' ? glassTabs() : undefined,
    localAgent: info.hasBundledAgent
      ? {
          bootstrap: () => invoke<{ address: string; setupCode: string }>('bootstrap_local_agent'),
          start: () => invoke<string>('start_local_agent'),
        }
      : undefined,
    chromeLink:
      info.platform === 'macos'
        ? {
            enable: enabled => invoke('chrome_link_enable', { enabled }),
            status: () => invoke('chrome_link_status'),
            send: (conn, line) => invoke('chrome_link_send', { conn, line }),
            close: (conn, message) => invoke('chrome_link_close', { conn, message }),
            listen: async handler => void (await listen<ChromeLinkEvent>('chrome-link', event => handler(event.payload))),
          }
        : undefined,
    pairingLinks: mobile ? { listen: async callback => void (await onOpenUrl(callback)), current: () => getCurrent() } : undefined,
    confirm: message => confirm(message, { title: 'Circle', kind: 'warning', okLabel: '确定', cancelLabel: '取消' }),
    alert: async text => void (await notice(text, { title: 'Circle', okLabel: '好' })),
    scanner: mobile
      ? {
          scan: async () => {
            let permission = await checkPermissions()
            if (permission !== 'granted') permission = await requestPermissions()
            if (permission !== 'granted') throw new Error('没有相机权限。到 设置 → Circle 里打开相机，或者粘贴配对码。')
            // Windowed: the camera is behind the page, which turns transparent and keeps its own cancel button.
            return (await scan({ windowed: true, formats: [Format.QRCode] })).content
          },
          cancel: () => cancel(),
        }
      : undefined,
    // Desktop only: a phone app is suspended while the browser is in front, so nothing would answer.
    oauthLoopback: mobile
      ? undefined
      : {
          listen: () => invoke<number>('oauth_listen'),
          wait: port => invoke<string>('oauth_wait', { port }),
          reply: (port, ok, message) => invoke('oauth_reply', { port, ok, message }),
        },
  })
}

/** iOS: the Liquid Glass tab bar drawn by the native `glass` plugin (src-tauri/plugins/glass). */
function glassTabs(): NativeTabs {
  return {
    set: (tabs, selected) => invoke('plugin:glass|set_tabs', { tabs, selected }),
    onSelect: callback => {
      const listener = addPluginListener<{ id: string }>('glass', 'select', event => callback(event.id))
      return () => void listener.then(l => l.unregister()).catch(() => {})
    },
  }
}
