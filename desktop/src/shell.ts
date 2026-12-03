// The Tauri shell: runs @circle/client-core in the page and implements CircleBridge on top of
// it. Native pieces come from the Rust side (src-tauri): JSON files for configuration and the
// history cache, the OS keychain for the device credential, and the HTTP / WebSocket plugins,
// whose requests go out from Rust (no CORS, no mixed-content blocking, and the WebSocket can
// send `Authorization: Bearer` like the other native clients).
//
// Another shell (a browser build, mobile) implements the same CircleBridge.
import { AccountClient, CircleClient, type Platform, type TimelineItem } from '@circle/client-core'
import { addPluginListener, Channel, invoke } from '@tauri-apps/api/core'
import { confirm, message as notice } from '@tauri-apps/plugin-dialog'
import { fetch as nativeFetch } from '@tauri-apps/plugin-http'
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'
import { openUrl } from '@tauri-apps/plugin-opener'
import NativeSocket, { type Message } from '@tauri-apps/plugin-websocket'
import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link'
import { Format, cancel, checkPermissions, requestPermissions, scan } from '@tauri-apps/plugin-barcode-scanner'
import type { AppState, CircleBridge, NativeTabs } from './bridge'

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
  const client = new CircleClient(platform)
  const account = new AccountClient(platform)
  await account.start()
  // circle-server's address: the last one used, else the public one (CIRCLE_CLOUD_URL overrides it).
  let accountServer = (await account.lastServer()) ?? info.defaultCloudUrl
  account.on('account', a => void (a && (accountServer = a.server)))

  const state = (): AppState => ({
    status: client.status,
    binding: client.binding,
    items: client.items(),
    defaults: { address: info.defaultAddress, deviceName: info.defaultDeviceName, accountServer, localAgent: info.hasBundledAgent },
    account: account.account,
    features: client.features(),
    reminders: client.reminders(),
    papers: client.papers(),
  })

  /** The account's token, for pairing through its own relay only: a pairing code can name any server. */
  const relayToken = async (code: string): Promise<string | undefined> => {
    if (!account.account) return undefined
    const { gateway } = client.inspectPairingCode(code)
    if (new URL(gateway).origin !== new URL(account.account.server).origin) return undefined
    return account.freshAccessToken().catch(() => undefined)
  }

  // The agent bundled with this app (macOS) runs on this Mac: the window talks to it on loopback,
  // never through the relay. Only other devices go through the relay.
  let localPairing: Promise<AppState> | undefined
  const connectLocalAgent = (deviceName: string, onStep: (step: string) => void): Promise<AppState> =>
    (localPairing ??= (async () => {
      onStep('正在启动本机 agent…')
      const { address, setupCode } = await invoke<{ address: string; setupCode: string }>('bootstrap_local_agent')
      onStep('正在连接本机 agent…')
      await client.pair(address, setupCode, deviceName)
      return state()
    })().finally(() => (localPairing = undefined)))

  /**
   * Every launch: start the bundled agent, then connect to it. A binding from an older build that
   * went through the relay, or to a port the agent no longer uses, is replaced by a loopback one.
   * Without a binding the welcome screen pairs (connectLocalAgent).
   */
  const keepLocalAgent = async (tries = 4): Promise<void> => {
    const binding = client.binding
    if (!info.hasBundledAgent || !binding) return
    try {
      const address = await invoke<string>('start_local_agent')
      if (!binding.e2e && binding.baseUrl === address) client.reconnectNow()
      else await connectLocalAgent(binding.device.name, () => {})
    } catch (e) {
      console.warn('local agent', e)
      if (tries > 1) setTimeout(() => void keepLocalAgent(tries - 1), 3000)
    }
  }

  // A pairing code opened from outside (the system camera, a link). Only ever shown, never used
  // before the person confirms it: any web page can open a circle:// link.
  let openedCode: string | undefined
  const openedListeners = new Set<(code: string) => void>()
  const opened = (urls: string[] | null) => {
    const code = urls?.find(u => u.startsWith('circle://pair'))
    if (!code) return
    openedCode = code
    openedListeners.forEach(l => l(code))
  }
  if (mobile) {
    await onOpenUrl(opened).catch(() => {})
    opened(await getCurrent().catch(() => null))
  }

  // ---- attention: system notifications while the window is in the background, dock badge
  let mayNotify: boolean | undefined
  const agentAnswers = () => client.status.phase === 'connected' && (client.status.agent.state === 'idle' || client.status.agent.state === 'running')
  // On a phone the app is either on screen or not; WKWebView reports no focus until the first
  // tap, which would ask for notification permission right at launch.
  const inForeground = () => document.visibilityState === 'visible' && (mobile || document.hasFocus())
  const notify = async (items: TimelineItem[]) => {
    if (inForeground()) return
    mayNotify ??= (await isPermissionGranted()) || (await requestPermission()) === 'granted'
    if (!mayNotify) return
    for (const item of items) {
      let body: string | undefined
      if (item.kind === 'card' && item.status === 'open') {
        body =
          item.card.kind === 'approval'
            ? `需要你批准：${approvalSubject(item.card.toolName, item.card.args)}`
            : item.card.kind === 'credential'
              ? `需要登录信息：${item.card.name ?? new URL(item.card.origin).host}`
              : (item.card.questions[0]?.question ?? '需要你选择')
      } else if (item.kind === 'assistant' && Date.now() - item.time < 10_000) {
        body = item.text.slice(0, 140)
      } else if (item.kind === 'reminder' && Date.now() - item.time < 60_000 && !agentAnswers()) {
        // Normally the agent's own message about it is the notification; with the agent away, say it ourselves.
        body = `提醒：${item.reminder.title}`
      }
      if (body) sendNotification({ title: 'Circle', body })
    }
  }
  const updateBadge = () => void invoke('set_badge', { count: client.items().filter(i => i.kind === 'card' && i.status === 'open').length }).catch(() => {})
  client.on('items', items => {
    void notify(items).catch(() => {})
    updateBadge()
  })
  client.on('reset', updateBadge)

  // After sleep or a network change the socket may be dead without anyone noticing yet.
  window.addEventListener('online', () => client.reconnectNow())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') client.reconnectNow()
  })

  // Links in replies open in the system browser, never in the app window.
  document.addEventListener('click', event => {
    const link = (event.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!link) return
    event.preventDefault()
    if (/^(https?|mailto):/.test(link.href)) void openUrl(link.href)
  })

  await client.start()
  void keepLocalAgent()

  return {
    platform: info.platform,
    nativeTabs: info.platform === 'ios' ? glassTabs() : undefined,
    state: async () => state(),
    probe: address => client.probe(address),
    inspectPairingCode: async code => client.inspectPairingCode(code),
    pairE2E: async (code, name) => {
      await client.pairE2E(code, name, await relayToken(code))
      return state()
    },
    pairingCode: () => client.createPairingCode(),
    secrets: () => client.secrets(),
    createSecret: input => client.createSecret(input),
    setSecret: (id, input) => client.setSecret(id, input),
    answerCredential: (cardId, answer) => client.answerCredential(cardId, answer),
    deleteSecret: id => client.deleteSecret(id),
    watchBrowser: (onMessage, onClose) => {
      let socket: WebSocket
      try {
        socket = client.openBrowserView()
      } catch {
        queueMicrotask(onClose)
        return () => {}
      }
      socket.onmessage = event => {
        try {
          onMessage(JSON.parse(String(event.data)))
        } catch {
          // a broken frame: skip it
        }
      }
      socket.onclose = () => onClose()
      return () => {
        socket.onclose = null
        socket.close()
      }
    },
    pair: async (address, code, name) => {
      await client.pair(address, code, name)
      return state()
    },
    send: async (text, attachments) => client.send(text, attachments),
    upload: (data, name, type) => client.uploadAttachment(new Uint8Array(data), name, type),
    attachment: id => client.attachmentData(id),
    saveAttachment: async (id, name) => {
      const { data } = await client.attachmentData(id)
      return invoke<boolean>('save_attachment', new Uint8Array(data), { headers: { 'x-name': encodeURIComponent(name) } })
    },
    answer: async (cardId, response) => client.answer(cardId, response),
    abort: async () => client.abort(),
    devices: () => client.devices(),
    revoke: id => client.revoke(id),
    connectors: () => client.connectors(),
    connect: async id => {
      const started = await client.connectConnector(id)
      // Only ever hand the system browser an https consent page from the server.
      if (new URL(started.url).protocol !== 'https:') throw new Error('服务器给的授权地址不安全，没有打开。')
      await openUrl(started.url)
      return started
    },
    disconnect: id => client.disconnectConnector(id),
    createReminder: input => client.createReminder(input),
    updateReminder: (id, patch) => client.updateReminder(id, patch),
    deleteReminder: id => client.deleteReminder(id),
    paperPdf: id => client.paperPdf(id),
    paperDocument: (kind, name) => client.paperDocument(kind, name),
    setToolPolicy: (id, tool, policy) => client.setToolPolicy(id, tool, policy),
    plugins: () => client.plugins(),
    setPluginEnabled: (id, enabled) => client.setPluginEnabled(id, enabled),
    setPluginToolPolicy: (id, tool, policy) => client.setPluginToolPolicy(id, tool, policy),
    setPluginKey: (id, name, value) => client.setPluginKey(id, name, value),
    deletePluginKey: (id, name) => client.deletePluginKey(id, name),
    settings: () => client.settings(),
    updateSettings: patch => client.updateSettings(patch),
    setCredential: (name, value) => client.setCredential(name, value),
    deleteCredential: name => client.deleteCredential(name),
    models: () => client.models(),
    signOut: async () => {
      await client.signOut()
      return state()
    },
    accountRegister: (server, email, password, invite) => account.register(server, email, password, invite),
    accountRules: server => account.rules(server),
    connectLocalAgent,
    onPairingLink: callback => {
      openedListeners.add(callback)
      if (openedCode) callback(openedCode)
      return () => void openedListeners.delete(callback)
    },
    clearPairingLink: () => void (openedCode = undefined),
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
    accountVerify: code => account.verify(code),
    accountLogin: (server, email, password) => account.login(server, email, password),
    accountProfile: () => account.profile(),
    accountLogout: () => account.logout(),
    accountLogoutAll: () => account.logoutAll(),
    onAccount: callback => account.on('account', callback),
    // The bundled agent may have stopped: start it again first.
    reconnect: async () => (info.hasBundledAgent && client.binding ? keepLocalAgent() : client.reconnectNow()),
    onStatus: callback => client.on('status', callback),
    onItems: callback => client.on('items', callback),
    onReset: callback => client.on('reset', callback),
    onToast: callback => client.on('toast', callback),
    onBinding: callback => client.on('binding', callback),
    onFeatures: callback => client.on('features', callback),
    onReminders: callback => client.on('reminders', callback),
    onSettings: callback => client.on('settings', callback),
    onPapers: callback => client.on('papers', callback),
  }
}

/** The command for a bash approval, else the tool name. */
function approvalSubject(toolName: string, args: string | undefined): string {
  try {
    const parsed = JSON.parse(args ?? '{}')
    if (toolName === 'bash' && typeof parsed?.command === 'string') return parsed.command.slice(0, 120)
  } catch {
    // arguments that are not JSON: fall back to the tool name
  }
  return toolName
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
