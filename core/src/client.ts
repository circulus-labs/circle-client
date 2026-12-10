// CircleClient: everything a Circle app does that is not drawing. One instance per app.
//
//   start() → binding? ── no ─► phase "setup" (welcome screen; probe() + pair())
//                         yes ─► redraw from cache, connect, hello { since: cursor },
//                                fold the replay in, resend unconfirmed messages, then live.
//
// Connection phases follow docs/connection-state.md §6. Messages typed while offline are
// kept in a persistent outbox and resent after reconnecting; the gateway drops duplicates.
//
// Besides the conversation, the client mirrors the server's optional features (GET /v1/info,
// which decide the sidebar's panels) and the user's reminders: fetched after every `ready`,
// then kept current by `reminder` / `reminder_deleted` frames. Both are cached for the next
// start. Reminder changes are applied locally at once and rolled back if the server refuses.
// The paper library (read-only here; the agent writes it) is fetched after `ready` and again on
// every `papers_changed` frame, and cached too; PDFs and documents are fetched when opened.
// The 动态 feed works the same way (`feeds_changed`); likes and hides apply locally at once, and
// pictures are fetched when a tile shows.
import {
  ATTACHMENTS_PER_MESSAGE,
  PROTOCOL_VERSION,
  type AgentStatus,
  type Attachment,
  type CardResponse,
  type ClientMessage,
  type ConnectorInfo,
  type ConnectorFinished,
  type OAuthClientFile,
  type MailWatchRequest,
  type ConnectResponse,
  type CredentialStatus,
  type DeviceInfo,
  type Feature,
  type FeedItem,
  type FeedPatch,
  type FeedsResponse,
  type InfoResponse,
  type CredentialAnswer,
  type CredentialAnswerResponse,
  type SecretInfo,
  type SecretInput,
  type BrowserProvider,
  type BrowserProviderInfo,
  type PushInfo,
  type PushSubscriptionInput,
  type ModelSettings,
  type ModelsResponse,
  type ModelDiscoveryRequest,
  type ModelDiscoveryResponse,
  type PaperDocument,
  type PaperDocumentKind,
  type PapersResponse,
  type Reminder,
  type ReminderInput,
  type ServerMessage,
  type SettingsPatch,
  type SettingsResponse,
  type ToolPolicy,
  type PluginInfo,
  type ExtensionInfo,
  type ExtensionInstallRequest,
  type ExtensionsResponse,
  type ContextReport,
  type MemoryDocument,
} from '@circle/protocol'
import { ApiError, GatewayApi } from './api.js'
import { E2EClient, decodePairingCode, fingerprint, type DeviceState } from '@circle/e2e'
import { E2ETransport } from './e2e.js'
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
  /** The server's optional features changed (they pick the sidebar's panels). */
  features: Feature[]
  /** The reminder list changed; the full list, in no particular order. */
  reminders: Reminder[]
  /** The model settings changed on the server (any device, a config import, or a rollback). */
  settings: ModelSettings & { lastError?: string }
  /** The paper library changed; the whole library. */
  papers: PapersResponse
  /** The 动态 feed changed: the items loaded so far (newest first), whether there are older ones, and the agent's work on it. */
  feeds: FeedsResponse
}

interface OutboxEntry {
  clientId: string
  text: string
  /** Already uploaded; only the ids go in the frame. */
  attachments?: Attachment[]
}

const PING_EVERY_MS = 25_000
const SILENCE_LIMIT_MS = 60_000
const STALE_AFTER_MS = PING_EVERY_MS + 10_000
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
  private featureList: Feature[] = []
  private readonly reminderMap = new Map<string, Reminder>()
  /** The newest `updatedAt` the server confirmed per reminder; older copies arriving late are ignored. */
  private readonly reminderVersions = new Map<string, number>()
  private paperLibrary: PapersResponse = { papers: [], documents: [] }
  /** A papers refetch is running / another one was asked for meanwhile. */
  private papersFetch: { again: boolean } | undefined
  private feed: FeedsResponse = emptyFeed()
  private feedFetch: { again: boolean } | undefined
  /** Likes and hides sent but not yet answered: laid over pages fetched meanwhile, which may predate them. */
  private readonly feedPatches = new Map<string, FeedPatch>()
  /** Items whose opening was already sent (or is in flight). */
  private readonly feedOpened = new Set<string>()
  /** Pictures already fetched, by item id (object URLs are the platform's business). */
  private readonly feedImages = new Map<string, Promise<{ data: ArrayBuffer; mimeType: string }>>()

  /** Set for an end-to-end binding: fetch and sockets go through the encrypted channel. */
  private transport: E2ETransport | undefined

  constructor(private readonly platform: Platform) {
    super()
  }

  // ------------------------------------------------------------------ lifecycle

  async start(): Promise<void> {
    this.stopped = false
    this.config = migrateConfig(await this.platform.kv.get(CONFIG_KEY))
    const binding = this.config.binding
    if (!binding) return this.setStatus({ phase: 'setup' })
    const credential = parseCredential(await this.platform.secrets.get(CREDENTIAL_KEY))
    this.token = credential?.accessToken
    this.transport?.close()
    this.transport = undefined
    if (!this.token || (binding.e2e && !credential?.e2e)) {
      // Config without a credential (e.g. keychain wiped): treat as signed out.
      return this.setStatus({ phase: 'needs-attention', reason: 'signed-out', detail: '这台设备的凭证不见了，请重新配对。' })
    }
    if (binding.e2e && credential?.e2e) this.transport = new E2ETransport(deviceState(binding, credential.e2e), this.platform.relaySocket)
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

  features(): Feature[] {
    return this.featureList
  }

  reminders(): Reminder[] {
    return [...this.reminderMap.values()]
  }

  papers(): PapersResponse {
    return this.paperLibrary
  }

  feeds(): FeedsResponse {
    return this.feed
  }

  // ------------------------------------------------------------------ 动态

  /** Asks the agent for new items now; the state (refreshing…) arrives with the next `feeds_changed`. */
  async refreshFeeds(): Promise<void> {
    const state = await this.api().refreshFeeds()
    this.setFeed({ ...this.feed, state })
  }

  /** Loads the next page of older items. */
  async loadMoreFeeds(): Promise<void> {
    const last = this.feed.items.at(-1)
    if (!this.feed.more || !last) return
    const page = await this.api().feeds(last.createdAt)
    const known = new Set(this.feed.items.map(i => i.id))
    this.setFeed({ items: [...this.feed.items, ...page.items.filter(i => !known.has(i.id))], more: page.more, state: page.state })
  }

  /**
   * The user opened an item: tells the server once, quietly (the agent learns what the user
   * reads; nothing on screen changes and a failure is ignored).
   */
  markFeedOpened(id: string): void {
    const item = this.feed.items.find(i => i.id === id)
    if (!item || item.openedAt !== undefined || this.feedOpened.has(id)) return
    this.feedOpened.add(id)
    void this.api()
      .patchFeedItem(id, { opened: true })
      .then(updated => {
        this.feed = { ...this.feed, items: this.feed.items.map(i => (i.id === id ? { ...i, openedAt: updated.openedAt } : i)) }
      })
      .catch(() => this.feedOpened.delete(id))
  }

  /** Likes or hides an item: shown at once, rolled back if the server refuses. */
  async patchFeedItem(id: string, patch: FeedPatch): Promise<FeedItem | undefined> {
    const before = this.feed.items.find(i => i.id === id)
    this.feedPatches.set(id, { ...this.feedPatches.get(id), ...patch })
    this.setFeed(this.feed)
    try {
      const updated = await this.api().patchFeedItem(id, patch)
      this.feedPatches.delete(id)
      this.setFeed({ ...this.feed, items: patch.hidden ? this.feed.items.filter(i => i.id !== id) : this.feed.items.map(i => (i.id === id ? updated : i)) })
      return updated
    } catch (error) {
      this.feedPatches.delete(id)
      // Put it back as it was (a hidden item returns to its place by time).
      if (before) {
        const items = this.feed.items.some(i => i.id === id)
          ? this.feed.items.map(i => (i.id === id ? before : i))
          : [...this.feed.items, before].sort((a, b) => b.createdAt - a.createdAt)
        this.setFeed({ ...this.feed, items })
      }
      throw error
    }
  }

  /** An item's picture (fetched once per run). */
  feedImage(id: string): Promise<{ data: ArrayBuffer; mimeType: string }> {
    let image = this.feedImages.get(id)
    if (!image) {
      image = this.api().feedImage(id)
      image.catch(() => this.feedImages.delete(id))
      this.feedImages.set(id, image)
    }
    return image
  }

  private setFeed(feed: FeedsResponse): void {
    const items =
      this.feedPatches.size === 0
        ? feed.items
        : feed.items
            .filter(i => !this.feedPatches.get(i.id)?.hidden)
            .map(i => {
              const liked = this.feedPatches.get(i.id)?.liked
              return liked === undefined || liked === i.liked ? i : { ...i, liked }
            })
    this.feed = items === feed.items ? feed : { ...feed, items }
    this.emit('feeds', this.feed)
    this.scheduleSave()
  }

  /** Refetches the feed's first pages (as many items as are loaded); changes arriving during a fetch cause one more. */
  private async refreshFeed(): Promise<void> {
    if (this.feedFetch) {
      this.feedFetch.again = true
      return
    }
    this.feedFetch = { again: false }
    try {
      do {
        this.feedFetch.again = false
        try {
          const loaded = Math.min(Math.max(this.feed.items.length, 40), 200)
          const page = await this.api().feeds(undefined, loaded)
          this.setFeed(page)
        } catch {
          // Offline or an old server: keep the cached feed; the next `ready` tries again.
          return
        }
      } while (this.feedFetch.again)
    } finally {
      this.feedFetch = undefined
    }
  }

  /** The user's site credentials (feature "secrets"), without their values. */
  secrets(): Promise<SecretInfo[]> {
    return this.api().secrets()
  }

  setSecret(id: string, input: SecretInput): Promise<SecretInfo> {
    return this.api().setSecret(id, input)
  }

  createSecret(input: SecretInput): Promise<SecretInfo> {
    return this.api().createSecret(input)
  }

  /** Answers a credential card with the login it asked for; the card closes with the handle. */
  answerCredential(cardId: string, answer: CredentialAnswer): Promise<CredentialAnswerResponse> {
    return this.api().answerCredential(cardId, answer)
  }

  deleteSecret(id: string): Promise<void> {
    return this.api().deleteSecret(id)
  }

  /** The agent's browser, live (feature "browser"): a socket of BrowserViewMessage JSON frames. */
  openBrowserView(): WebSocket {
    const binding = this.config.binding
    if (!binding || !this.token) throw new Error('not set up')
    const url = `${binding.baseUrl.replace(/^http/, 'ws')}/v1/browser`
    return this.transport ? this.transport.openSocket(url) : this.platform.openSocket(url, this.token)
  }

  /**
   * The user's Chrome, linked through Circle's extension and this app (feature "browser-link"):
   * a socket of BrowserLinkFrame JSON frames, hello first.
   */
  openBrowserLink(): WebSocket {
    const binding = this.config.binding
    if (!binding || !this.token) throw new Error('not set up')
    const url = `${binding.baseUrl.replace(/^http/, 'ws')}/v1/browser/link`
    return this.transport ? this.transport.openSocket(url) : this.platform.openSocket(url, this.token)
  }

  browserProvider(): Promise<BrowserProviderInfo> {
    return this.api().browserProvider()
  }

  /** Web Push (feature "push"): the server's key and this device's subscription. */
  pushInfo(): Promise<PushInfo> {
    return this.api().pushInfo()
  }

  subscribePush(subscription: PushSubscriptionInput): Promise<PushInfo> {
    return this.api().subscribePush(subscription)
  }

  unsubscribePush(): Promise<PushInfo> {
    return this.api().unsubscribePush()
  }

  testPush(): Promise<void> {
    return this.api().testPush()
  }

  setBrowserProvider(provider: BrowserProvider): Promise<BrowserProviderInfo> {
    return this.api().setBrowserProvider(provider)
  }

  /** A paper's PDF bytes, for the reader. */
  paperPdf(id: string): Promise<ArrayBuffer> {
    return this.api().paperPdf(id)
  }

  /** A note's or translation's Markdown. */
  paperDocument(kind: PaperDocumentKind, name: string): Promise<PaperDocument> {
    return this.api().paperDocument(kind, name)
  }

  /** Try again now (after waking from sleep, network change, or a click on "reconnect"). */
  reconnectNow(): void {
    if (!this.config.binding || this.current.phase === 'needs-attention') return
    if (this.current.phase === 'connected') {
      // Timers stop while the app sleeps or sits in the background, so "connected" may be out of date:
      // a live connection answered a ping within the last interval.
      if (Date.now() - this.lastHeard > STALE_AFTER_MS) this.socket?.close(4101, 'silent')
      return
    }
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
    this.transport?.close()
    this.transport = undefined
    return this.bind(binding, { accessToken: paired.token })
  }

  /** What a pairing code says, before using it: where the relay is and the agent's fingerprint to compare. */
  inspectPairingCode(code: string): { gateway: string; fingerprint: string } {
    const parsed = decodePairingCode(code)
    return { gateway: parsed.gateway, fingerprint: fingerprint(parsed.agentKey) }
  }

  /** Pairs end-to-end with the agent named in a pairing code (plan B) and connects. */
  async pairE2E(code: string, deviceName: string, accountToken?: string): Promise<Binding> {
    let paired
    try {
      paired = await E2EClient.pair(code.trim(), {
        name: deviceName.trim(),
        platform: this.platform.client.platform,
        ...(accountToken ? { accountToken } : {}),
        ...(this.platform.relaySocket ? { WebSocket: this.platform.relaySocket } : {}),
      })
    } catch (error) {
      const reason = (error as { code?: string }).code
      if (reason === 'rejected') throw new Error('配对码不对、已经用过或者过期了，也可能不是这个 agent 的码。')
      if (reason === 'offline') throw new Error('agent 现在不在线：确认那台电脑开着、Circle 在运行，再试一次。')
      throw new Error(`连不上中继：${(error as Error).message}`)
    }
    const { state } = paired
    const info = (await paired.client.request('GET', '/v1/info')).json<InfoResponse>()
    const binding: Binding = {
      kind: 'self-hosted',
      baseUrl: state.gateway.replace(/\/+$/, ''),
      serverId: info.serverId,
      label: `${new URL(state.gateway).host} · 端到端加密`,
      device: { id: state.deviceId, name: deviceName.trim() },
      e2e: { agentId: state.agentId, agentKey: state.agentKey, fingerprint: paired.client.agentFingerprint },
      boundAt: new Date().toISOString(),
    }
    this.transport?.close()
    this.transport = new E2ETransport(state, this.platform.relaySocket, paired.client)
    // The gateway credential is not used end to end: the agent's endpoint knows the device by its key.
    return this.bind(binding, { accessToken: 'e2e', e2e: { deviceSecret: state.deviceSecret, relayToken: state.relayToken } })
  }

  /**
   * A one-time pairing code (from the agent) for adding another device: through the end-to-end
   * channel, or from the home server's loopback entry on the agent's own Mac.
   */
  async createPairingCode(): Promise<{ code: string; fingerprint: string; expiresAt: number }> {
    if (!this.transport) return this.api().e2ePairing()
    const res = await (await this.transport.ensure()).request('POST', '/e2e/pairing')
    if (res.status !== 200) throw new Error(`agent 没有给出配对码（HTTP ${res.status}）`)
    return res.json()
  }

  private async bind(binding: Binding, credential: DeviceCredential): Promise<Binding> {
    await this.platform.secrets.set(CREDENTIAL_KEY, JSON.stringify(credential))
    this.token = credential.accessToken
    this.config = { ...this.config, binding }
    await this.platform.kv.set(CONFIG_KEY, this.config)
    this.timeline = new Timeline()
    this.outbox = []
    this.clearServerState()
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

  /** With `redirectUri`, the device catches the provider's redirect and passes it to finishConnect(). */
  connectConnector(id: string, redirectUri?: string): Promise<ConnectResponse> {
    return this.api().connect(id, redirectUri)
  }

  /**
   * True when the server is reached only through the end-to-end relay: a browser cannot reach it,
   * so OAuth redirects have to come back to the device.
   */
  get endToEnd(): boolean {
    return Boolean(this.config.binding?.e2e)
  }

  setToolPolicy(id: string, tool: string, policy: ToolPolicy): Promise<ConnectorInfo> {
    return this.api().setToolPolicy(id, tool, policy)
  }

  setConnectorToken(id: string, token: string): Promise<ConnectorInfo> {
    return this.api().setConnectorToken(id, token)
  }

  compact(): Promise<{ text: string }> {
    return this.api().compact()
  }

  contextReport(): Promise<ContextReport> {
    return this.api().contextReport()
  }

  memory(): Promise<MemoryDocument> {
    return this.api().memory()
  }

  saveMemory(text: string): Promise<MemoryDocument> {
    return this.api().saveMemory(text)
  }

  extensions(): Promise<ExtensionsResponse> {
    return this.api().extensions()
  }

  installExtension(request: ExtensionInstallRequest): Promise<ExtensionInfo> {
    return this.api().installExtension(request)
  }

  setExtensionEnabled(id: string, enabled: boolean): Promise<ExtensionInfo> {
    return this.api().setExtensionEnabled(id, enabled)
  }

  removeExtension(id: string): Promise<void> {
    return this.api().removeExtension(id)
  }

  importOAuthClient(id: string, file: OAuthClientFile): Promise<ConnectorInfo> {
    return this.api().importOAuthClient(id, file)
  }

  setConnectorWatch(id: string, body: MailWatchRequest): Promise<ConnectorInfo> {
    return this.api().setConnectorWatch(id, body)
  }

  removeOAuthClient(id: string): Promise<ConnectorInfo> {
    return this.api().removeOAuthClient(id)
  }

  finishConnect(id: string, url: string): Promise<ConnectorFinished> {
    return this.api().finishConnect(id, url)
  }

  disconnectConnector(id: string): Promise<void> {
    return this.api().disconnect(id)
  }

  plugins(): Promise<PluginInfo[]> {
    return this.api().plugins()
  }

  setPluginEnabled(id: string, enabled: boolean): Promise<PluginInfo> {
    return this.api().setPluginEnabled(id, enabled)
  }

  setPluginToolPolicy(id: string, tool: string, policy: ToolPolicy): Promise<PluginInfo> {
    return this.api().setPluginToolPolicy(id, tool, policy)
  }

  setPluginKey(id: string, name: string, value: string): Promise<PluginInfo> {
    return this.api().setPluginKey(id, name, value)
  }

  deletePluginKey(id: string, name: string): Promise<PluginInfo> {
    return this.api().deletePluginKey(id, name)
  }

  // ------------------------------------------------------------------ model settings

  settings(): Promise<SettingsResponse> {
    return this.api().settings()
  }

  updateSettings(patch: SettingsPatch): Promise<SettingsResponse> {
    return this.api().updateSettings(patch)
  }

  setCredential(name: string, value: string): Promise<CredentialStatus> {
    return this.api().setCredential(name, value)
  }

  deleteCredential(name: string): Promise<CredentialStatus> {
    return this.api().deleteCredential(name)
  }

  models(): Promise<ModelsResponse> {
    return this.api().models()
  }

  discoverModels(request: ModelDiscoveryRequest): Promise<ModelDiscoveryResponse> {
    return this.api().discoverModels(request)
  }

  // ------------------------------------------------------------------ reminders

  /** 立即开始: the agent runs the reminder's task now (feature "tasks"); a one-off task is then done. */
  async runReminder(id: string): Promise<Reminder> {
    const updated = await this.api().runReminder(id)
    this.acceptReminder(updated)
    return updated
  }

  async createReminder(input: ReminderInput): Promise<Reminder> {
    const created = await this.api().createReminder(input)
    this.acceptReminder(created)
    return created
  }

  /** Applies the change locally right away; rolls it back if the server refuses. */
  async updateReminder(id: string, patch: ReminderInput): Promise<Reminder> {
    const before = this.reminderMap.get(id)
    if (before) this.setReminders(() => this.reminderMap.set(id, applyPatch(before, patch, Date.now())))
    try {
      const updated = await this.api().updateReminder(id, patch)
      this.acceptReminder(updated)
      return updated
    } catch (error) {
      if (before && this.reminderMap.get(id) !== before) this.setReminders(() => this.reminderMap.set(id, before))
      throw error
    }
  }

  async deleteReminder(id: string): Promise<void> {
    const before = this.reminderMap.get(id)
    if (before) this.setReminders(() => this.reminderMap.delete(id))
    try {
      await this.api().deleteReminder(id)
    } catch (error) {
      if (before && (error as ApiError).status !== 404) this.setReminders(() => this.reminderMap.set(id, before))
      throw error
    }
  }

  /** A reminder from the server (frame or answer), unless a newer copy is already here. */
  private acceptReminder(reminder: Reminder): void {
    if ((this.reminderVersions.get(reminder.id) ?? -1) > reminder.updatedAt) return
    this.reminderVersions.set(reminder.id, reminder.updatedAt)
    this.setReminders(() => this.reminderMap.set(reminder.id, reminder))
  }

  private setReminders(change: () => void): void {
    change()
    this.emit('reminders', this.reminders())
    this.scheduleSave()
  }

  /** After `ready`: what the server offers (it may have been updated) and, if it keeps them, the reminders. */
  private async refreshServerState(): Promise<void> {
    const api = this.api()
    try {
      const info = await api.info()
      const features = info.features ?? []
      if (features.join() !== this.featureList.join()) {
        this.featureList = features
        this.emit('features', features)
        this.scheduleSave()
      }
      if (features.includes('papers')) void this.refreshPapers()
      if (features.includes('feeds')) void this.refreshFeed()
      if (!features.includes('reminders')) return
      const list = await api.reminders()
      this.reminderVersions.clear()
      this.setReminders(() => {
        this.reminderMap.clear()
        for (const reminder of list) {
          this.reminderMap.set(reminder.id, reminder)
          this.reminderVersions.set(reminder.id, reminder.updatedAt)
        }
      })
    } catch {
      // Offline again or an old server: keep what we have; the next `ready` tries again.
    }
  }

  /** Refetches the paper library; changes arriving during a fetch cause one more. */
  private async refreshPapers(): Promise<void> {
    if (this.papersFetch) {
      this.papersFetch.again = true
      return
    }
    this.papersFetch = { again: false }
    try {
      do {
        this.papersFetch.again = false
        try {
          this.paperLibrary = await this.api().papers()
          this.emit('papers', this.paperLibrary)
          this.scheduleSave()
        } catch {
          // Offline or an old server: keep the cached library; the next `ready` tries again.
          return
        }
      } while (this.papersFetch.again)
    } finally {
      this.papersFetch = undefined
    }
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
      socket = this.transport ? this.transport.openSocket(url) : this.platform.openSocket(url, this.token)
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
      case 'reminder':
        return this.acceptReminder(message.reminder)
      case 'reminder_deleted':
        this.reminderVersions.delete(message.id)
        if (this.reminderMap.has(message.id)) this.setReminders(() => this.reminderMap.delete(message.id))
        return
      case 'settings':
        this.emit('settings', message.settings)
        return
      case 'papers_changed':
        void this.refreshPapers()
        return
      case 'feeds_changed':
        void this.refreshFeed()
        return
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
      this.clearServerState()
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
    void this.refreshServerState()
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
    this.transport?.close()
    this.transport = undefined
    this.config = { ...this.config, binding: null }
    await this.platform.kv.set(CONFIG_KEY, this.config)
    await this.platform.secrets.delete(CREDENTIAL_KEY)
    if (serverId) await this.platform.cache.delete(cacheKey(serverId))
    this.timeline = new Timeline()
    this.outbox = []
    this.clearServerState()
    this.emit('binding', null)
    this.emit('reset', [])
    this.setStatus({ phase: 'setup' })
  }

  // ------------------------------------------------------------------ helpers

  private api(): GatewayApi {
    const binding = this.config.binding
    if (!binding) throw new Error('not set up')
    return new GatewayApi(binding.baseUrl, this.token, this.transport?.fetch ?? this.platform.fetch)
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

  private clearServerState(): void {
    this.reminderMap.clear()
    this.reminderVersions.clear()
    this.featureList = []
    this.paperLibrary = { papers: [], documents: [] }
    this.feed = emptyFeed()
    this.feedImages.clear()
    this.feedPatches.clear()
    this.emit('reminders', [])
    this.emit('features', [])
    this.emit('papers', this.paperLibrary)
    this.emit('feeds', this.feed)
  }

  private async loadCache(serverId: string): Promise<void> {
    const cached = await this.platform.cache.get<CacheEntry>(cacheKey(serverId))
    this.timeline = new Timeline(cached?.timeline)
    this.outbox = Array.isArray(cached?.outbox) ? cached.outbox : []
    this.featureList = Array.isArray(cached?.features) ? cached.features : []
    this.reminderMap.clear()
    this.reminderVersions.clear()
    for (const reminder of Array.isArray(cached?.reminders) ? cached.reminders : []) this.reminderMap.set(reminder.id, reminder)
    this.paperLibrary = Array.isArray(cached?.papers?.papers) && Array.isArray(cached?.papers?.documents) ? cached.papers : { papers: [], documents: [] }
    // A cached feed is shown as it was, but never as refreshing: that state is the server's to tell.
    this.feed = Array.isArray(cached?.feeds?.items) ? { ...cached.feeds, state: { ...cached.feeds.state, refreshing: false } } : emptyFeed()
    this.feedImages.clear()
    this.emit('features', this.featureList)
    this.emit('reminders', this.reminders())
    this.emit('papers', this.paperLibrary)
    this.emit('feeds', this.feed)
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
    const entry: CacheEntry = {
      timeline: this.timeline.snapshot(),
      outbox: this.outbox,
      features: this.featureList,
      reminders: this.reminders(),
      papers: this.paperLibrary,
      feeds: { ...this.feed, items: this.feed.items.slice(0, 100) },
    }
    void this.platform.cache.set(cacheKey(serverId), entry)
  }
}

const cacheKey = (serverId: string) => `history/${serverId}`

interface CacheEntry {
  timeline: TimelineSnapshot
  outbox: OutboxEntry[]
  features?: Feature[]
  reminders?: Reminder[]
  papers?: PapersResponse
  feeds?: FeedsResponse
}

const emptyFeed = (): FeedsResponse => ({ items: [], more: false, state: { refreshing: false } })

/** What the server will make of a patch (see the gateway's reminders.ts), to show it before it answers. */
export function applyPatch(reminder: Reminder, patch: ReminderInput, now: number): Reminder {
  const next: Reminder = { ...reminder, updatedAt: now }
  const set = <K extends 'notes' | 'dueDate' | 'dueAt' | 'completedAt' | 'task' | 'repeat'>(key: K, value: Reminder[K] | null | undefined) => {
    if (value === null || value === undefined) delete next[key]
    else next[key] = value
  }
  if (patch.title !== undefined) next.title = patch.title
  if (patch.notes !== undefined) set('notes', patch.notes)
  if (patch.task !== undefined) set('task', patch.task)
  if (patch.repeat !== undefined) set('repeat', patch.repeat)
  if (patch.dueDate !== undefined) {
    set('dueDate', patch.dueDate)
    if (patch.dueDate !== null) {
      delete next.dueAt
      if (patch.repeat === undefined) delete next.repeat
    }
  }
  if (patch.dueAt !== undefined) {
    set('dueAt', patch.dueAt)
    if (patch.dueAt !== null) delete next.dueDate
  }
  if (next.dueAt !== reminder.dueAt) delete next.firedAt
  if (patch.completed !== undefined && patch.completed !== reminder.completed) {
    next.completed = patch.completed
    set('completedAt', patch.completed ? now : undefined)
  }
  return next
}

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

function deviceState(binding: Binding, secret: NonNullable<DeviceCredential['e2e']>): DeviceState {
  return {
    v: 1,
    gateway: binding.baseUrl,
    agentId: binding.e2e!.agentId,
    agentKey: binding.e2e!.agentKey,
    deviceSecret: secret.deviceSecret,
    relayToken: secret.relayToken,
    deviceId: binding.device.id,
  }
}
