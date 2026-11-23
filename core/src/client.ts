// CircleClient: everything a Circle app does that is not drawing. One instance per app.
//
//   start() → binding? ── no ─► phase "setup" (welcome screen; probe() + pair())
//                         yes ─► redraw from cache, connect, hello { since: cursor },
//                                fold the replay in, resend unconfirmed messages, then live.
//
// Connection phases follow docs/connection-state.md §6. Messages typed while offline are
// kept in a persistent outbox and resent after reconnecting; the gateway drops duplicates.
import { ATTACHMENTS_PER_MESSAGE, PROTOCOL_VERSION, type AgentStatus, type Attachment, type CardResponse, type ClientMessage, type ConnectorInfo, type ConnectResponse, type DeviceInfo, type ToolPolicy, type InfoResponse, type ServerMessage } from '@circle/protocol'
import { ApiError, GatewayApi } from './api.js'
import { CONFIG_KEY, CREDENTIAL_KEY, emptyConfig, isInsecureRemote, migrateConfig, normalizeBaseUrl, type Binding, type ClientConfig, type DeviceCredential } from './config.js'
import { Emitter, type Platform } from './platform.js'
import { Timeline, type TimelineItem, type TimelineSnapshot } from './timeline.js'

export type ConnectionStatus =
  | { phase: 'setup' }
  | { phase: 'connecting' }
  | { phase: 'connected'; agent: AgentStatus }
  | { phase: 'reconnecting'; attempt: number; nextRetryAt: number; detail?: string }
  | { phase: 'needs-attention'; reason: 'signed-out' | 'client-outdated'; detail?: string }

export interface ClientEvents extends Record<string, unknown> {
  status: ConnectionStatus
  /** Items that were added or changed. */
  items: TimelineItem[]
  /** Redraw everything (start, pairing, server reset, history gap). */
  reset: TimelineItem[]
  /** Something to tell the user once, e.g. an error frame from the gateway. */
  toast: { level: 'info' | 'warning' | 'error'; text: string }
  binding: Binding | null
}

interface OutboxEntry {
  clientId: string
  text: string
  /** Already uploaded; only the ids go in the frame. */
  attachments?: Attachment[]
}

const PING_EVERY_MS = 25_000
const SILENCE_LIMIT_MS = 60_000
const READY_TIMEOUT_MS = 15_000

export class CircleClient extends Emitter<ClientEvents> {
  private config: ClientConfig = emptyConfig()
  private token: string | undefined
  private timeline = new Timeline()
  private outbox: OutboxEntry[] = []
  private current: ConnectionStatus = { phase: 'setup' }

  private socket: WebSocket | undefined
  private attempt = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private pingTimer: ReturnType<typeof setInterval> | undefined
  private readyTimer: ReturnType<typeof setTimeout> | undefined
  private lastHeard = 0
  private synced = false
  private replay: { left: number; rebuilding: boolean } | undefined
  private pendingCards: import('@circle/protocol').Card[] = []
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private stopped = false

  constructor(private readonly platform: Platform) {
    super()
  }

  // ------------------------------------------------------------------ lifecycle

  async start(): Promise<void> {
    this.stopped = false
    this.config = migrateConfig(await this.platform.kv.get(CONFIG_KEY))
    const binding = this.config.binding
    if (!binding) return this.setStatus({ phase: 'setup' })
    this.token = parseCredential(await this.platform.secrets.get(CREDENTIAL_KEY))?.accessToken
    if (!this.token) {
      // Config without a credential (e.g. keychain wiped): treat as signed out.
      return this.setStatus({ phase: 'needs-attention', reason: 'signed-out', detail: '这台设备的凭证不见了，请重新配对。' })
    }
    await this.loadCache(binding.serverId)
    this.emit('reset', this.timeline.list())
    this.connect()
  }

  /** Closes the connection; the instance can be started again. */
  stop(): void {
    this.stopped = true
    this.closeSocket()
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.flushCache()
  }

  get status(): ConnectionStatus {
    return this.current
  }

  get binding(): Binding | null {
    return this.config.binding
  }

  items(): TimelineItem[] {
    return this.timeline.list()
  }

  /** Try again now (after waking from sleep, network change, or a click on "reconnect"). */
  reconnectNow(): void {
    if (!this.config.binding || this.current.phase === 'needs-attention' || this.current.phase === 'connected') return
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.attempt = 0
    this.connect()
  }

  // ------------------------------------------------------------------ setup

  /** Checks that an address is a Circle gateway. */
  async probe(address: string): Promise<{ baseUrl: string; info: InfoResponse; insecure: boolean }> {
    const baseUrl = normalizeBaseUrl(address)
    const info = await new GatewayApi(baseUrl, undefined, this.platform.fetch).info()
    if (info.protocol > PROTOCOL_VERSION) throw new Error('这个服务器比客户端新，请先更新客户端。')
    return { baseUrl, info, insecure: isInsecureRemote(baseUrl) }
  }

  /** Pairs this device with a setup code and connects. */
  async pair(address: string, setupCode: string, deviceName: string): Promise<Binding> {
    const { baseUrl, info } = await this.probe(address)
    let paired
    try {
      paired = await new GatewayApi(baseUrl, undefined, this.platform.fetch).pair(setupCode.trim(), deviceName.trim(), this.platform.client.platform)
    } catch (error) {
      const e = error as ApiError
      if (e.status === 403) throw new Error('设置码不对、已经用过或者过期了。')
      if (e.status === 429) throw new Error('失败次数太多，请过几分钟再试。')
      throw error
    }
    const binding: Binding = {
      kind: 'self-hosted',
      baseUrl,
      serverId: info.serverId,
      label: new URL(baseUrl).host,
      device: { id: paired.deviceId, name: deviceName.trim() },
      boundAt: new Date().toISOString(),
    }
    await this.platform.secrets.set(CREDENTIAL_KEY, JSON.stringify({ accessToken: paired.token } satisfies DeviceCredential))
    this.token = paired.token
    this.config = { ...this.config, binding }
    await this.platform.kv.set(CONFIG_KEY, this.config)
    this.timeline = new Timeline()
    this.outbox = []
    this.emit('binding', binding)
    this.emit('reset', [])
    this.stopped = false
    this.connect()
    return binding
  }

  /** Revokes this device on the server (best effort) and forgets everything locally. */
  async signOut(): Promise<void> {
    const binding = this.config.binding
    if (binding && this.token) {
      await this.api()
        .revoke(binding.device.id)
        .catch(() => {})
    }
    await this.forget()
  }

  // ------------------------------------------------------------------ conversation

  /**
   * Sends a message (queued while offline). `attachments` come from uploadAttachment(), which
   * needs the server, so a message with files can only be composed while connected; once
   * uploaded it queues like any other. Returns its client id.
   */
  send(text: string, attachments: Attachment[] = []): string {
    const body = text.trim()
    if (!body && attachments.length === 0) throw new Error('empty message')
    if (attachments.length > ATTACHMENTS_PER_MESSAGE) throw new Error(`一条消息最多带 ${ATTACHMENTS_PER_MESSAGE} 个附件。`)
    const clientId = randomId()
    const entry: OutboxEntry = attachments.length > 0 ? { clientId, text: body, attachments } : { clientId, text: body }
    this.outbox.push(entry)
    this.emit('items', [this.timeline.addPending(clientId, body, Date.now(), attachments)])
    this.scheduleSave()
    if (this.synced) this.sendFrame(userMessage(entry))
    return clientId
  }

  /** Uploads a file to the server; pass the result to send(). */
  uploadAttachment(data: Uint8Array | ArrayBuffer | Blob, name: string, mimeType: string): Promise<Attachment> {
    return this.api().uploadAttachment(data, name, mimeType)
  }

  /** A sent attachment's bytes, e.g. to show an image another device sent. */
  attachmentData(id: string): Promise<{ data: ArrayBuffer; mimeType: string }> {
    return this.api().attachment(id)
  }

  answer(cardId: string, response: CardResponse): void {
    if (!this.synced) throw new Error('还没连上服务器，等连上再回答。')
    this.sendFrame({ type: 'card_response', cardId, response })
  }

  abort(): void {
    if (!this.synced) throw new Error('还没连上服务器。')
    this.sendFrame({ type: 'abort' })
  }

  devices(): Promise<DeviceInfo[]> {
    return this.api().devices()
  }

  async revoke(deviceId: string): Promise<void> {
    await this.api().revoke(deviceId)
  }

  connectors(): Promise<ConnectorInfo[]> {
    return this.api().connectors()
  }

  connectConnector(id: string): Promise<ConnectResponse> {
    return this.api().connect(id)
  }

  setToolPolicy(id: string, tool: string, policy: ToolPolicy): Promise<ConnectorInfo> {
    return this.api().setToolPolicy(id, tool, policy)
  }

  disconnectConnector(id: string): Promise<void> {
    return this.api().disconnect(id)
  }

  // ------------------------------------------------------------------ connection

  private connect(): void {
    const binding = this.config.binding
    if (!binding || !this.token || this.stopped) return
    this.closeSocket()
    this.synced = false
    if (this.attempt === 0) this.setStatus({ phase: 'connecting' })
    const url = `${binding.baseUrl.replace(/^http/, 'ws')}/v1/client`
    let socket: WebSocket
    try {
      socket = this.platform.openSocket(url, this.token)
    } catch (error) {
      return this.retry((error as Error).message)
    }
    this.socket = socket
    let opened = false
    socket.onopen = () => {
      opened = true
      this.lastHeard = Date.now()
      this.send0(socket, { type: 'hello', since: this.timeline.cursor > 0 ? this.timeline.cursor : null, client: { name: this.platform.client.name, version: this.platform.client.version } })
      this.readyTimer = setTimeout(() => socket.close(4100, 'no ready'), READY_TIMEOUT_MS)
      this.pingTimer = setInterval(() => {
        if (Date.now() - this.lastHeard > SILENCE_LIMIT_MS) return socket.close(4101, 'silent')
        this.send0(socket, { type: 'ping' })
      }, PING_EVERY_MS)
    }
    socket.onmessage = event => {
      if (this.socket !== socket) return
      this.lastHeard = Date.now()
      let message: ServerMessage
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      this.onMessage(message)
    }
    socket.onerror = () => {
      // onclose follows with the details we act on.
    }
    socket.onclose = event => {
      if (this.socket !== socket) return
      this.socket = undefined
      this.clearTimers()
      this.synced = false
      if (this.stopped) return
      if (event.code === 4001) return void this.signedOut('这台设备已在别的设备上被移除。')
      if (!opened) {
        // Browsers hide the HTTP status of a refused upgrade; ask the API whether we are still paired.
        void this.api()
          .devices()
          .then(
            () => this.retry('连不上服务器'),
            (error: ApiError) => (error.status === 401 ? this.signedOut('这台设备的凭证已失效，请重新配对。') : this.retry(error.message)),
          )
        return
      }
      this.retry(event.code === 1012 ? '服务器正在重启' : '连接断开了')
    }
  }

  private onMessage(message: ServerMessage): void {
    switch (message.type) {
      case 'ready':
        return void this.onReady(message)
      case 'event': {
        const changed = this.timeline.apply(message.event)
        if (message.event.kind === 'user_message') this.confirmed(message.event.clientId)
        if (this.replay) {
          this.replay.left -= 1
          if (!this.replay.rebuilding && changed.length > 0) this.emit('items', changed)
          if (this.replay.left <= 0) this.afterReplay()
        } else if (changed.length > 0) {
          this.emit('items', changed)
        }
        this.scheduleSave()
        return
      }
      case 'agent':
        if (this.synced) this.setStatus({ phase: 'connected', agent: message.agent })
        return
      case 'user_message_accepted':
        return this.confirmed(message.id)
      case 'error':
        this.emit('toast', { level: 'error', text: errorText(message.code, message.message) })
        return
      case 'pong':
        return
    }
  }

  private async onReady(message: Extract<ServerMessage, { type: 'ready' }>): Promise<void> {
    if (this.readyTimer) clearTimeout(this.readyTimer)
    const binding = this.config.binding!
    let rebuilding = false
    if (message.serverId !== binding.serverId) {
      // The server's data was reset: what we cached belongs to a conversation that no longer exists.
      this.timeline.clear()
      this.outbox = []
      this.config = { ...this.config, binding: { ...binding, serverId: message.serverId } }
      await this.platform.kv.set(CONFIG_KEY, this.config)
      this.emit('binding', this.config.binding)
      this.emit('toast', { level: 'warning', text: '服务器被重置过，以前的对话记录已清空。' })
      this.emit('reset', [])
      // The replay on this connection was cut for our stale cursor; ask again from scratch.
      this.connect()
      return
    } else if (message.replay.from > this.timeline.cursor && this.timeline.cursor > 0) {
      // Too far behind to catch up event by event; start over from the recent window.
      this.timeline.clear()
      rebuilding = true
    }
    this.pendingCards = message.pendingCards
    this.attempt = 0
    this.replay = { left: message.replay.count, rebuilding }
    this.setStatus({ phase: 'connected', agent: message.agent })
    if (message.replay.count === 0) this.afterReplay()
  }

  private afterReplay(): void {
    const rebuilding = this.replay?.rebuilding
    this.replay = undefined
    const changed = this.timeline.syncOpenCards(this.pendingCards)
    if (rebuilding) this.emit('reset', this.timeline.list())
    else if (changed.length > 0) this.emit('items', changed)
    this.synced = true
    // Messages typed while offline (or not yet confirmed): the gateway ignores ids it already has.
    for (const entry of this.outbox) this.sendFrame(userMessage(entry))
    this.scheduleSave()
  }

  private confirmed(clientId: string): void {
    const before = this.outbox.length
    this.outbox = this.outbox.filter(entry => entry.clientId !== clientId)
    if (this.outbox.length !== before) this.scheduleSave()
  }

  private retry(detail: string): void {
    if (this.stopped) return
    this.attempt += 1
    const base = Math.min(30_000, 1000 * 2 ** Math.min(this.attempt - 1, 5))
    const delay = Math.round(base * (0.5 + Math.random() * 0.5))
    this.setStatus({ phase: 'reconnecting', attempt: this.attempt, nextRetryAt: Date.now() + delay, detail })
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => this.connect(), delay)
  }

  private async signedOut(detail: string): Promise<void> {
    await this.forget()
    this.setStatus({ phase: 'needs-attention', reason: 'signed-out', detail })
  }

  /** Clears binding, credential and cache, and goes back to setup. */
  private async forget(): Promise<void> {
    const serverId = this.config.binding?.serverId
    this.stopped = true
    this.closeSocket()
    if (this.retryTimer) clearTimeout(this.retryTimer)
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.token = undefined
    this.config = { ...this.config, binding: null }
    await this.platform.kv.set(CONFIG_KEY, this.config)
    await this.platform.secrets.delete(CREDENTIAL_KEY)
    if (serverId) await this.platform.cache.delete(cacheKey(serverId))
    this.timeline = new Timeline()
    this.outbox = []
    this.emit('binding', null)
    this.emit('reset', [])
    this.setStatus({ phase: 'setup' })
  }

  // ------------------------------------------------------------------ helpers

  private api(): GatewayApi {
    const binding = this.config.binding
    if (!binding) throw new Error('not set up')
    return new GatewayApi(binding.baseUrl, this.token, this.platform.fetch)
  }

  private sendFrame(message: ClientMessage): void {
    if (this.socket) this.send0(this.socket, message)
  }

  private send0(socket: WebSocket, message: ClientMessage): void {
    if (socket.readyState === 1) socket.send(JSON.stringify(message))
  }

  private closeSocket(): void {
    const socket = this.socket
    this.socket = undefined
    this.clearTimers()
    this.synced = false
    this.replay = undefined
    if (socket) {
      socket.onclose = null
      socket.onmessage = null
      try {
        socket.close(1000)
      } catch {
        // already closed
      }
    }
  }

  private clearTimers(): void {
    if (this.pingTimer) clearInterval(this.pingTimer)
    if (this.readyTimer) clearTimeout(this.readyTimer)
    this.pingTimer = undefined
    this.readyTimer = undefined
  }

  private setStatus(status: ConnectionStatus): void {
    this.current = status
    this.emit('status', status)
  }

  private async loadCache(serverId: string): Promise<void> {
    const cached = await this.platform.cache.get<{ timeline: TimelineSnapshot; outbox: OutboxEntry[] }>(cacheKey(serverId))
    this.timeline = new Timeline(cached?.timeline)
    this.outbox = Array.isArray(cached?.outbox) ? cached.outbox : []
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.flushCache(), 300)
  }

  private flushCache(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    const serverId = this.config.binding?.serverId
    if (!serverId) return
    void this.platform.cache.set(cacheKey(serverId), { timeline: this.timeline.snapshot(), outbox: this.outbox })
  }
}

const cacheKey = (serverId: string) => `history/${serverId}`

function userMessage(entry: OutboxEntry): ClientMessage {
  const ids = (entry.attachments ?? []).map(a => a.id)
  return ids.length > 0 ? { type: 'user_message', id: entry.clientId, text: entry.text, attachments: ids } : { type: 'user_message', id: entry.clientId, text: entry.text }
}

function randomId(): string {
  return globalThis.crypto.randomUUID()
}

function errorText(code: string, message: string): string {
  switch (code) {
    case 'unknown_card':
      return '这张卡片已经回答过或失效了。'
    case 'agent_unavailable':
      return `agent 现在不可用：${message}`
    case 'bad_response':
      return `回答不完整：${message}`
    case 'unknown_attachment':
      return '附件在服务器上找不到了，请重新添加后再发。'
    default:
      return message
  }
}

function parseCredential(raw: string | undefined): DeviceCredential | undefined {
  if (!raw) return undefined
  try {
    const value = JSON.parse(raw) as DeviceCredential
    return typeof value?.accessToken === 'string' ? value : undefined
  } catch {
    return undefined
  }
}
