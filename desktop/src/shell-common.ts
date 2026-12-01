// What every shell shares: runs @circle/client-core in the page and implements CircleBridge on
// top of it. A shell only supplies a Host: the platform pieces core needs (storage, the device
// credential, sockets) and the few things the page asks of the system (notifications, a badge,
// opening links, saving files).
//
// - shell.ts      the Tauri app (desktop, iOS): native storage, keychain, HTTP and WebSocket plugins
// - web-shell.ts  the web app in a browser (also added to a phone's home screen)
import { CircleClient, type Platform, type TimelineItem } from '@circle/client-core'
import type { AppState, CircleBridge, NativeTabs } from './bridge'

export interface HostInfo {
  /** Also set as `body[data-platform]` for the styles: 'macos', 'windows', 'linux', 'ios', 'android' or 'web'. */
  platform: string
  version: string
  defaultAddress: string
  defaultDeviceName: string
}

export interface Host {
  info: HostInfo
  platform: Platform
  /** Shows a system notification, asking for permission the first time; silently does nothing without it. */
  notify(body: string): Promise<void>
  /** Open cards waiting for the user (dock / home screen badge, or the page title). */
  setBadge(count: number): void
  /** Opens a link outside the app: the system browser, or a new tab. */
  openUrl(url: string): Promise<void>
  /** Offers a file to the user to keep; false if they cancelled. */
  saveFile(data: ArrayBuffer, name: string): Promise<boolean>
  /** Present where the platform draws its own tab bar (iOS app). */
  nativeTabs?: NativeTabs
}

export async function createBridge(host: Host): Promise<CircleBridge> {
  const { info } = host
  const client = new CircleClient(host.platform)

  const state = (): AppState => ({
    status: client.status,
    binding: client.binding,
    items: client.items(),
    defaults: { address: info.defaultAddress, deviceName: info.defaultDeviceName },
    features: client.features(),
    reminders: client.reminders(),
    papers: client.papers(),
  })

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
      if (body) await host.notify(body)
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

  return {
    platform: info.platform,
    nativeTabs: host.nativeTabs,
    state: async () => state(),
    probe: address => client.probe(address),
    inspectPairingCode: async code => client.inspectPairingCode(code),
    pairE2E: async (code, name) => {
      await client.pairE2E(code, name)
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
      return host.saveFile(data, name)
    },
    answer: async (cardId, response) => client.answer(cardId, response),
    abort: async () => client.abort(),
    devices: () => client.devices(),
    revoke: id => client.revoke(id),
    connectors: () => client.connectors(),
    connect: async id => {
      const started = await client.connectConnector(id)
      // Only ever hand the browser an https consent page from the server.
      if (new URL(started.url).protocol !== 'https:') throw new Error('服务器给的授权地址不安全，没有打开。')
      await host.openUrl(started.url)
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
    reconnect: async () => client.reconnectNow(),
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
