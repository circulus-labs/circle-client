// What every shell shares: runs @circle/client-core in the page and implements CircleBridge on
// top of it. A shell only supplies a Host: the platform pieces core needs (storage, the device
// credential, sockets) and the few things the page asks of the system (notifications, a badge,
// opening links, saving files).
//
// - shell.ts      the Tauri app (desktop, iOS): native storage, keychain, HTTP and WebSocket plugins
// - web-shell.ts  the web app in a browser (also added to a phone's home screen)
import { AccountClient, CircleClient, type Feature, type Platform, type PushInfo, type PushSubscriptionInput, type TimelineItem } from '@circle/client-core'
import type { AppState, ChromeLinkStatus, CircleBridge, NativeTabs, PushControl } from './bridge'

export interface HostInfo {
  /** Also set as `body[data-platform]` for the styles: 'macos', 'windows', 'linux', 'ios', 'android' or 'web'. */
  platform: string
  version: string
  defaultAddress: string
  defaultDeviceName: string
  /** circle-server (accounts and their relay), used until the person picks another one. */
  defaultCloudUrl: string
}

export interface Host {
  info: HostInfo
  platform: Platform
  /**
   * Shows a system notification; silently does nothing without permission. A notification with
   * the same `tag` (also used by Web Push) replaces the earlier one instead of adding another.
   */
  notify(body: string, tag?: string): Promise<void>
  /** Open cards waiting for the user (dock / home screen badge, or the page title). */
  setBadge(count: number): void
  /** Opens a link outside the app: the system browser, or a new tab. */
  openUrl(url: string): Promise<void>
  /** Offers a file to the user to keep; false if they cancelled. */
  saveFile(data: ArrayBuffer, name: string): Promise<boolean>
  /** Present where the platform draws its own tab bar (iOS app). */
  nativeTabs?: NativeTabs
  /** The agent bundled with the app (macOS): it runs on this machine and is reached on loopback. */
  localAgent?: {
    /** Starts it; its address and a setup code for pairing with it. */
    bootstrap(): Promise<{ address: string; setupCode: string }>
    /** Starts it if needed; its address. */
    start(): Promise<string>
  }
  /** circle://pair links opened from outside the app (the camera, another app). Phone apps only. */
  pairingLinks?: {
    listen(callback: (urls: string[] | null) => void): Promise<void>
    current(): Promise<string[] | null>
  }
  /** Native dialogs, where the webview's own ones do not work (iOS). */
  confirm?: (message: string) => Promise<boolean>
  alert?: (message: string) => Promise<void>
  /** Phone apps: reads one QR code with the camera. */
  scanner?: { scan(): Promise<string>; cancel(): Promise<void> }
  /** macOS app: the native end of Circle's Chrome extension (src-tauri/src/chrome.rs). */
  chromeLink?: ChromeLinkHost
  /**
   * Desktop app: catches an OAuth redirect on this device's loopback (src-tauri/src/oauth.rs).
   * Needed when the server is reached only through the end-to-end relay: the browser cannot reach
   * it, so the provider comes back to the device, which passes the address on as if pasted
   * (POST /v1/connectors/:id/finish), through the encrypted tunnel.
   */
  oauthLoopback?: {
    /** Starts listening on a free 127.0.0.1 port; its number. */
    listen(): Promise<number>
    /** The redirect's query string, once the browser arrives (rejects after a timeout). */
    wait(port: number): Promise<string>
    /** Shows the outcome in the browser tab and stops listening. */
    reply(port: number, ok: boolean, message: string): Promise<void>
  }
  /** Web app: Web Push on top of the server's push API (web-push.ts). */
  push?: (server: PushServer) => PushControl
}

/** The server's side of Web Push, for the shell that has it. */
export interface PushServer {
  features(): Feature[]
  onFeatures(callback: (features: Feature[]) => void): void
  /** Whether this device is paired and connected, so the server can be asked. */
  connected(): boolean
  onConnected(callback: () => void): void
  info(): Promise<PushInfo>
  subscribe(subscription: PushSubscriptionInput): Promise<PushInfo>
  unsubscribe(): Promise<PushInfo>
  test(): Promise<void>
}

/** The redirect the provider sends the browser to when the device catches it itself. */
const loopbackRedirect = (port: number) => `http://127.0.0.1:${port}/oauth/callback`

export type ChromeLinkEvent = { kind: 'open'; conn: number } | { kind: 'frame'; conn: number; line: string } | { kind: 'close'; conn: number }

export interface ChromeLinkHost {
  enable(enabled: boolean): Promise<void>
  status(): Promise<ChromeLinkStatus>
  send(conn: number, line: string): Promise<void>
  close(conn: number, message?: string): Promise<void>
  listen(handler: (event: ChromeLinkEvent) => void): Promise<void>
}

const CHROME_LINK_KEY = 'chrome-link'

/**
 * Carries the extension's link to the agent's home server (WS /v1/browser/link), through the same
 * connection as everything else: loopback for this Mac's own agent, end to end for one elsewhere.
 * The frames are not read here. Turned on with the "我的 Chrome" setting.
 */
async function relayChromeLink(host: ChromeLinkHost, client: CircleClient, kv: Platform['kv']): Promise<void> {
  type Link = { socket?: WebSocket; queue: string[] }
  const links = new Map<number, Link>()
  await host.listen(event => {
    if (event.kind === 'open') {
      const link: Link = { queue: [] }
      links.set(event.conn, link)
      let socket: WebSocket
      try {
        socket = client.openBrowserLink()
      } catch {
        links.delete(event.conn)
        void host.close(event.conn, 'Circle 还没有连上 agent')
        return
      }
      link.socket = socket
      socket.onopen = () => {
        for (const line of link.queue.splice(0)) socket.send(line)
      }
      socket.onmessage = message => void host.send(event.conn, String(message.data)).catch(() => socket.close())
      socket.onclose = () => {
        links.delete(event.conn)
        void host.close(event.conn, '连不上 Circle 的 agent')
      }
      return
    }
    const link = links.get(event.conn)
    if (!link) return
    if (event.kind === 'close') {
      links.delete(event.conn)
      if (link.socket) {
        link.socket.onclose = null
        link.socket.close()
      }
      return
    }
    if (link.socket?.readyState === 1) link.socket.send(event.line)
    else link.queue.push(event.line)
  })
  await host.enable((await kv.get<boolean>(CHROME_LINK_KEY)) === true)
}

export async function createBridge(host: Host): Promise<CircleBridge> {
  const { info } = host
  const client = new CircleClient(host.platform)
  const account = new AccountClient(host.platform)
  await account.start()
  // circle-server's address: the last one used, else the default one.
  let accountServer = (await account.lastServer()) ?? info.defaultCloudUrl
  account.on('account', a => void (a && (accountServer = a.server)))
  const { localAgent } = host

  const state = (): AppState => ({
    status: client.status,
    binding: client.binding,
    items: client.items(),
    defaults: { address: info.defaultAddress, deviceName: info.defaultDeviceName, accountServer, localAgent: !!localAgent },
    account: account.account,
    features: client.features(),
    reminders: client.reminders(),
    papers: client.papers(),
    feeds: client.feeds(),
  })

  /**
   * Waits for the provider's redirect on the loopback port, passes the address on like a pasted
   * one, and shows the outcome in the browser tab. The settings pane sees it by polling connectors.
   */
  const finishOnDevice = async (loopback: NonNullable<Host['oauthLoopback']>, id: string, port: number) => {
    let query: string
    try {
      query = await loopback.wait(port)
    } catch (error) {
      console.warn('connector authorization ended without a callback:', error)
      return
    }
    try {
      const done = await client.finishConnect(id, `${loopbackRedirect(port)}?${query}`)
      await loopback.reply(port, true, `${done.name} 已连接到 Circle（${done.account}）。`)
    } catch (error) {
      await loopback.reply(port, false, (error as Error).message || '连接没有完成。').catch(() => {})
    }
  }

  /** The account's token, for pairing through its own relay only: a pairing code can name any server. */
  const relayToken = async (code: string): Promise<string | undefined> => {
    if (!account.account) return undefined
    const { gateway } = client.inspectPairingCode(code)
    if (new URL(gateway).origin !== new URL(account.account.server).origin) return undefined
    return account.freshAccessToken().catch(() => undefined)
  }

  // The bundled agent runs on this machine: the window talks to it on loopback, never through the
  // relay. Only other devices go through the relay.
  let localPairing: Promise<AppState> | undefined
  const connectLocalAgent = (deviceName: string, onStep: (step: string) => void): Promise<AppState> => {
    if (!localAgent) return Promise.reject(new Error('这里没有自带的 agent。'))
    return (localPairing ??= (async () => {
      onStep('正在启动本机 agent…')
      const { address, setupCode } = await localAgent.bootstrap()
      onStep('正在连接本机 agent…')
      await client.pair(address, setupCode, deviceName)
      return state()
    })().finally(() => (localPairing = undefined)))
  }

  /**
   * Every launch: start the bundled agent, then connect to it. A binding from an older build that
   * went through the relay, or to a port the agent no longer uses, is replaced by a loopback one,
   * and so is one whose credential is gone (an update that keeps it elsewhere, a cleared store):
   * this window belongs to the agent on this Mac, so it pairs again by itself instead of asking.
   * Without a binding the welcome screen pairs (connectLocalAgent).
   */
  const keepLocalAgent = async (tries = 4): Promise<void> => {
    const binding = client.binding
    if (!localAgent || !binding) return
    try {
      const address = await localAgent.start()
      const lost = client.status.phase === 'needs-attention' && client.status.reason === 'signed-out'
      if (!lost && !binding.e2e && binding.baseUrl === address) client.reconnectNow()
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
  if (host.pairingLinks) {
    await host.pairingLinks.listen(opened).catch(() => {})
    opened(await host.pairingLinks.current().catch(() => null))
  }

  // ---- attention: system notifications while the app is in the background, a badge
  const agentAnswers = () => client.status.phase === 'connected' && (client.status.agent.state === 'idle' || client.status.agent.state === 'running')
  // On a phone the app is either on screen or not; WKWebView reports no focus until the first
  // tap, which would ask for notification permission right at launch.
  const mobile = info.platform === 'ios' || info.platform === 'android'
  const inForeground = () => document.visibilityState === 'visible' && (mobile || document.hasFocus())
  const notify = async (items: TimelineItem[]) => {
    if (inForeground()) return
    for (const item of items) {
      let body: string | undefined
      let tag: string | undefined
      if (item.kind === 'card' && item.status === 'open') {
        body =
          item.card.kind === 'approval'
            ? `需要你批准：${approvalSubject(item.card.toolName, item.card.args)}`
            : item.card.kind === 'credential'
              ? `需要登录信息：${item.card.name ?? new URL(item.card.origin).host}`
              : item.card.kind === 'browser'
                ? `需要你在浏览器里操作：${item.card.reason}`
              : (item.card.questions[0]?.question ?? '需要你选择')
      } else if (item.kind === 'assistant' && Date.now() - item.time < 10_000) {
        body = item.text.slice(0, 140)
      } else if (item.kind === 'reminder' && Date.now() - item.time < 60_000 && !agentAnswers()) {
        // Normally the agent's own message about it is the notification; with the agent away, say it ourselves.
        body = `提醒：${item.reminder.title}`
        // The same tag as the gateway's Web Push for it: one notification, not two.
        tag = `reminder:${item.reminder.id}`
      }
      if (body) await host.notify(body, tag)
    }
  }
  const updateBadge = () => host.setBadge(client.items().filter(i => i.kind === 'card' && i.status === 'open').length)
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

  // Links in replies open outside the app, never in its own window.
  document.addEventListener('click', event => {
    const link = (event.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!link) return
    event.preventDefault()
    if (/^(https?|mailto):/.test(link.href)) void host.openUrl(link.href)
  })

  await client.start()
  void keepLocalAgent()
  const chromeLink = host.chromeLink
  if (chromeLink) void relayChromeLink(chromeLink, client, host.platform.kv).catch(error => console.warn('[chrome] link unavailable', error))

  const push = host.push?.({
    features: () => client.features(),
    onFeatures: callback => void client.on('features', callback),
    connected: () => client.status.phase === 'connected',
    // Once per connection, not on every agent status change.
    onConnected: callback => {
      let was = client.status.phase === 'connected'
      client.on('status', status => {
        const now = status.phase === 'connected'
        if (now && !was) callback()
        was = now
      })
    },
    info: () => client.pushInfo(),
    subscribe: subscription => client.subscribePush(subscription),
    unsubscribe: () => client.unsubscribePush(),
    test: () => client.testPush(),
  })

  return {
    platform: info.platform,
    hasLocalAgent: !!localAgent,
    push,
    nativeTabs: host.nativeTabs,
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
    browserProvider: () => client.browserProvider(),
    setBrowserProvider: provider => client.setBrowserProvider(provider),
    chromeLink: chromeLink
      ? {
          status: () => chromeLink.status(),
          setEnabled: async enabled => {
            await host.platform.kv.set(CHROME_LINK_KEY, enabled)
            await chromeLink.enable(enabled)
          },
        }
      : undefined,
    watchBrowser: (onMessage, onClose) => {
      let socket: WebSocket
      try {
        socket = client.openBrowserView()
      } catch {
        queueMicrotask(onClose)
        return { stop: () => {}, send: () => {} }
      }
      socket.onmessage = event => {
        try {
          onMessage(JSON.parse(String(event.data)))
        } catch {
          // a broken frame: skip it
        }
      }
      socket.onclose = () => onClose()
      return {
        stop: () => {
          socket.onclose = null
          socket.close()
        },
        send: message => {
          if (socket.readyState === 1) socket.send(JSON.stringify(message))
        },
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
      return host.saveFile(data, name)
    },
    answer: async (cardId, response) => client.answer(cardId, response),
    abort: async () => client.abort(),
    devices: () => client.devices(),
    revoke: id => client.revoke(id),
    connectors: () => client.connectors(),
    connect: async id => {
      const loopback = client.endToEnd ? host.oauthLoopback : undefined
      const port = loopback ? await loopback.listen() : undefined
      try {
        const started = await client.connectConnector(id, port === undefined ? undefined : loopbackRedirect(port))
        // Only ever hand the browser an https consent page from the server.
        if (new URL(started.url).protocol !== 'https:') throw new Error('服务器给的授权地址不安全，没有打开。')
        await host.openUrl(started.url)
        if (loopback && port !== undefined) void finishOnDevice(loopback, id, port)
        return started
      } catch (error) {
        if (loopback && port !== undefined) void loopback.reply(port, false, '').catch(() => {})
        throw error
      }
    },
    disconnect: id => client.disconnectConnector(id),
    importOAuthClient: (id, file) => client.importOAuthClient(id, file),
    removeOAuthClient: id => client.removeOAuthClient(id),
    setConnectorWatch: (id, body) => client.setConnectorWatch(id, body),
    finishConnect: (id, url) => client.finishConnect(id, url),
    createReminder: input => client.createReminder(input),
    updateReminder: (id, patch) => client.updateReminder(id, patch),
    deleteReminder: id => client.deleteReminder(id),
    runReminder: id => client.runReminder(id),
    refreshFeeds: () => client.refreshFeeds(),
    loadMoreFeeds: () => client.loadMoreFeeds(),
    patchFeedItem: (id, patch) => client.patchFeedItem(id, patch),
    markFeedOpened: id => client.markFeedOpened(id),
    feedImage: id => client.feedImage(id),
    paperPdf: id => client.paperPdf(id),
    paperDocument: (kind, name) => client.paperDocument(kind, name),
    setToolPolicy: (id, tool, policy) => client.setToolPolicy(id, tool, policy),
    setConnectorToken: (id, token) => client.setConnectorToken(id, token),
    compact: () => client.compact(),
    contextReport: () => client.contextReport(),
    memory: () => client.memory(),
    saveMemory: text => client.saveMemory(text),
    extensions: () => client.extensions(),
    installExtension: request => client.installExtension(request),
    setExtensionEnabled: (id, enabled) => client.setExtensionEnabled(id, enabled),
    removeExtension: id => client.removeExtension(id),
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
    discoverModels: request => client.discoverModels(request),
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
    confirm: host.confirm,
    alert: host.alert,
    scanner: host.scanner,
    accountVerify: code => account.verify(code),
    accountLogin: (server, email, password) => account.login(server, email, password),
    accountProfile: () => account.profile(),
    accountLogout: () => account.logout(),
    accountLogoutAll: () => account.logoutAll(),
    onAccount: callback => account.on('account', callback),
    // The bundled agent may have stopped: start it again first.
    reconnect: async () => (localAgent && client.binding ? keepLocalAgent() : client.reconnectNow()),
    onStatus: callback => client.on('status', callback),
    onItems: callback => client.on('items', callback),
    onReset: callback => client.on('reset', callback),
    onToast: callback => client.on('toast', callback),
    onBinding: callback => client.on('binding', callback),
    onFeatures: callback => client.on('features', callback),
    onReminders: callback => client.on('reminders', callback),
    onSettings: callback => client.on('settings', callback),
    onPapers: callback => client.on('papers', callback),
    onFeeds: callback => client.on('feeds', callback),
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
