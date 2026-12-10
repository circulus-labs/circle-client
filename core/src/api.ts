// HTTP part of the Circle client protocol (see @circle/protocol and circle-docs/architecture.md).
import type {
  Attachment,
  ConnectorInfo,
  ConnectRequest,
  ConnectResponse,
  ConnectorFinished,
  ConnectorFinishRequest,
  OAuthClientFile,
  MailWatchRequest,
  CredentialRequest,
  CredentialStatus,
  DeviceInfo,
  FeedItem,
  FeedPatch,
  FeedsResponse,
  FeedState,
  HistoryResponse,
  InfoResponse,
  ModelsResponse,
  ModelDiscoveryRequest,
  ModelDiscoveryResponse,
  PairResponse,
  PaperDocument,
  PaperDocumentKind,
  PapersResponse,
  PluginEnabledRequest,
  PluginInfo,
  PluginsResponse,
  PushInfo,
  PushSubscriptionInput,
  Reminder,
  ReminderInput,
  RemindersResponse,
  CredentialAnswer,
  CredentialAnswerResponse,
  SecretInfo,
  SecretInput,
  SecretsResponse,
  BrowserProvider,
  BrowserProviderInfo,
  SettingsPatch,
  SettingsResponse,
  ToolPolicy,
  ToolPolicyRequest,
  ConnectorTokenRequest,
  ExtensionInfo,
  ExtensionInstallRequest,
  ExtensionPatch,
  ExtensionsResponse,
  ContextReport,
  MemoryDocument,
} from '@circle/protocol'

/** A failed request's reason: native fetch shells reject with a bare string, not an Error. */
const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** Thrown when the address does not answer like a Circle gateway at all. */
export class NotAGatewayError extends Error {}

export class GatewayApi {
  constructor(
    readonly baseUrl: string,
    private readonly token: string | undefined,
    private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  /** GET /v1/info. Rejects with NotAGatewayError when something else (or nothing) answers. */
  async info(timeoutMs = 5000): Promise<InfoResponse> {
    let res: Response
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v1/info`, { signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      throw new NotAGatewayError(`连不上 ${this.baseUrl}：${(error as Error).message}`)
    }
    const body = (await res.json().catch(() => undefined)) as InfoResponse | undefined
    if (!res.ok || body?.service !== 'circle-gateway') throw new NotAGatewayError(`${this.baseUrl} 不是 Circle 服务器`)
    return body
  }

  pair(setupCode: string, deviceName: string, platform: string): Promise<PairResponse> {
    return this.request('POST', '/v1/pair', { setupCode, deviceName, platform })
  }

  async devices(): Promise<DeviceInfo[]> {
    return (await this.request<{ devices: DeviceInfo[] }>('GET', '/v1/devices')).devices
  }

  async revoke(deviceId: string): Promise<void> {
    await this.request('DELETE', `/v1/devices/${encodeURIComponent(deviceId)}`)
  }

  async connectors(): Promise<ConnectorInfo[]> {
    return (await this.request<{ connectors: ConnectorInfo[] }>('GET', '/v1/connectors')).connectors
  }

  /**
   * Starts authorizing a connector; open the returned URL in the user's browser. With a
   * `redirectUri` (the device's own loopback) the provider comes back to the device, which passes
   * the address on to finishConnect().
   */
  connect(id: string, redirectUri?: string): Promise<ConnectResponse> {
    const body: ConnectRequest | undefined = redirectUri === undefined ? undefined : { redirectUri }
    return this.request('POST', `/v1/connectors/${encodeURIComponent(id)}/connect`, body)
  }

  /** Sets how one of a connector's tools may run; returns the connector's updated info. */
  setToolPolicy(id: string, tool: string, policy: ToolPolicy): Promise<ConnectorInfo> {
    const body: ToolPolicyRequest = { policy }
    return this.request('PUT', `/v1/connectors/${encodeURIComponent(id)}/tools/${encodeURIComponent(tool)}`, body)
  }

  /**
   * Imports the user's own Google OAuth client: `file` is the parsed client_secret_….json that
   * Google Cloud Console downloads for a "Desktop app" client. Returns the connector's updated info.
   */
  importOAuthClient(id: string, file: OAuthClientFile): Promise<ConnectorInfo> {
    return this.request('PUT', `/v1/connectors/${encodeURIComponent(id)}/oauth-client`, file)
  }

  /** Turns the connector's mail watch on or off, or changes its interval; returns the connector's info. */
  setConnectorWatch(id: string, body: MailWatchRequest): Promise<ConnectorInfo> {
    return this.request('PUT', `/v1/connectors/${encodeURIComponent(id)}/watch`, body)
  }

  /** Forgets an imported OAuth client (its grants are disconnected). */
  removeOAuthClient(id: string): Promise<ConnectorInfo> {
    return this.request('DELETE', `/v1/connectors/${encodeURIComponent(id)}/oauth-client`)
  }

  /** Finishes authorizing from the address the browser ended up on, when it could not reach the server. */
  finishConnect(id: string, url: string): Promise<ConnectorFinished> {
    const body: ConnectorFinishRequest = { url }
    return this.request('POST', `/v1/connectors/${encodeURIComponent(id)}/finish`, body)
  }

  /** Connects a token connector (GitHub, Notion, Hugging Face) with the personal token the user made there. */
  setConnectorToken(id: string, token: string): Promise<ConnectorInfo> {
    const body: ConnectorTokenRequest = { token }
    return this.request('PUT', `/v1/connectors/${encodeURIComponent(id)}/token`, body)
  }

  /** The composer's /compact: compact the conversation now. */
  compact(): Promise<{ text: string }> {
    return this.request('POST', '/v1/conversation/compact')
  }

  /** Settings → 上下文: where the last request's tokens went. */
  contextReport(): Promise<ContextReport> {
    return this.request('GET', '/v1/context')
  }

  /** USER.md, the user's profile the agent keeps. */
  memory(): Promise<MemoryDocument> {
    return this.request('GET', '/v1/context/memory')
  }

  saveMemory(text: string): Promise<MemoryDocument> {
    return this.request('PUT', '/v1/context/memory', { text })
  }

  /** The plugin and connector packages the user installed (feature `extensions`). */
  extensions(): Promise<ExtensionsResponse> {
    return this.request('GET', '/v1/extensions')
  }

  /** Installs a package from npm, GitHub or a folder on the agent's computer; the agent restarts once idle. */
  installExtension(request: ExtensionInstallRequest): Promise<ExtensionInfo> {
    return this.request('POST', '/v1/extensions', request)
  }

  setExtensionEnabled(id: string, enabled: boolean): Promise<ExtensionInfo> {
    const body: ExtensionPatch = { enabled }
    return this.request('PUT', `/v1/extensions/${encodeURIComponent(id)}`, body)
  }

  async removeExtension(id: string): Promise<void> {
    await this.request('DELETE', `/v1/extensions/${encodeURIComponent(id)}`)
  }

  async disconnect(id: string): Promise<void> {
    await this.request('DELETE', `/v1/connectors/${encodeURIComponent(id)}`)
  }

  /** The agent's plugins with their switches and tool permissions. An older server has none (404). */
  async plugins(): Promise<PluginInfo[]> {
    return (await this.request<PluginsResponse>('GET', '/v1/plugins')).plugins
  }

  /** Turns a plugin on or off; returns its updated info. */
  setPluginEnabled(id: string, enabled: boolean): Promise<PluginInfo> {
    const body: PluginEnabledRequest = { enabled }
    return this.request('PUT', `/v1/plugins/${encodeURIComponent(id)}`, body)
  }

  /** Sets how one of a plugin's tools may run; returns the plugin's updated info. */
  setPluginToolPolicy(id: string, tool: string, policy: ToolPolicy): Promise<PluginInfo> {
    const body: ToolPolicyRequest = { policy }
    return this.request('PUT', `/v1/plugins/${encodeURIComponent(id)}/tools/${encodeURIComponent(tool)}`, body)
  }

  /** Hands a plugin's key to the agent's credential store through the server; returns the plugin's updated info (key states only). */
  setPluginKey(id: string, name: string, value: string): Promise<PluginInfo> {
    const body: CredentialRequest = { value }
    return this.request('PUT', `/v1/plugins/${encodeURIComponent(id)}/keys/${encodeURIComponent(name)}`, body)
  }

  /** Removes a plugin's key from the agent's credential store. */
  deletePluginKey(id: string, name: string): Promise<PluginInfo> {
    return this.request('DELETE', `/v1/plugins/${encodeURIComponent(id)}/keys/${encodeURIComponent(name)}`)
  }

  async reminders(): Promise<Reminder[]> {
    return (await this.request<RemindersResponse>('GET', '/v1/reminders')).reminders
  }

  createReminder(input: ReminderInput): Promise<Reminder> {
    return this.request('POST', '/v1/reminders', input)
  }

  updateReminder(id: string, patch: ReminderInput): Promise<Reminder> {
    return this.request('PATCH', `/v1/reminders/${encodeURIComponent(id)}`, patch)
  }

  async deleteReminder(id: string): Promise<void> {
    await this.request('DELETE', `/v1/reminders/${encodeURIComponent(id)}`)
  }

  /** POST /v1/reminders/:id/run (feature "tasks"): 立即开始 — the agent runs the reminder's task now. */
  runReminder(id: string): Promise<Reminder> {
    return this.request('POST', `/v1/reminders/${encodeURIComponent(id)}/run`)
  }

  /** GET /v1/feeds (feature "feeds"): the 动态 feed, newest first; `before` (a createdAt) pages back. */
  feeds(before?: number, limit = 40): Promise<FeedsResponse> {
    return this.request('GET', `/v1/feeds?limit=${limit}${before !== undefined ? `&before=${before}` : ''}`)
  }

  /** POST /v1/feeds/refresh: asks the agent for new items; answers the feed's state. */
  refreshFeeds(): Promise<FeedState> {
    return this.request('POST', '/v1/feeds/refresh')
  }

  /** PATCH /v1/feeds/:id: like or hide an item. */
  patchFeedItem(id: string, patch: FeedPatch): Promise<FeedItem> {
    return this.request('PATCH', `/v1/feeds/${encodeURIComponent(id)}`, patch)
  }

  /** GET /v1/feeds/:id/image: the item's picture. */
  async feedImage(id: string): Promise<{ data: ArrayBuffer; mimeType: string }> {
    let res: Response
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v1/feeds/${encodeURIComponent(id)}/image`, { headers: this.auth(), signal: AbortSignal.timeout(60_000) })
    } catch (error) {
      throw new ApiError(0, `连不上服务器：${reason(error)}`)
    }
    if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`)
    return { data: await res.arrayBuffer(), mimeType: res.headers.get('content-type') ?? 'image/jpeg' }
  }

  /** POST /v1/e2e/pairing (home mode, feature "e2e-pairing"): a pairing code for a device that comes through the relay. */
  e2ePairing(): Promise<{ code: string; fingerprint: string; expiresAt: number }> {
    return this.request('POST', '/v1/e2e/pairing')
  }

  /** GET /v1/secrets: the user's site credentials, without their values. */
  async secrets(): Promise<SecretInfo[]> {
    return (await this.request<SecretsResponse>('GET', '/v1/secrets')).secrets
  }

  /** POST /v1/secrets: a new credential; the server picks its handle. */
  createSecret(input: SecretInput): Promise<SecretInfo> {
    return this.request('POST', '/v1/secrets', input)
  }

  /** POST /v1/cards/:id/credential: the login a credential card asked for, straight to the agent's browserd. */
  answerCredential(cardId: string, answer: CredentialAnswer): Promise<CredentialAnswerResponse> {
    return this.request('POST', `/v1/cards/${encodeURIComponent(cardId)}/credential`, answer)
  }

  /** PUT /v1/secrets/:id: change a credential; an empty password keeps the stored one. */
  setSecret(id: string, input: SecretInput): Promise<SecretInfo> {
    return this.request('PUT', `/v1/secrets/${encodeURIComponent(id)}`, input)
  }

  async deleteSecret(id: string): Promise<void> {
    await this.request('DELETE', `/v1/secrets/${encodeURIComponent(id)}`)
  }

  /** GET /v1/browser/provider (feature "browser-link"): the agent's own browser, or the user's Chrome. */
  browserProvider(): Promise<BrowserProviderInfo> {
    return this.request('GET', '/v1/browser/provider')
  }

  setBrowserProvider(provider: BrowserProvider): Promise<BrowserProviderInfo> {
    return this.request('PUT', '/v1/browser/provider', { provider })
  }

  /** GET /v1/push (feature "push"): the server's VAPID key and this device's push subscription. */
  pushInfo(): Promise<PushInfo> {
    return this.request('GET', '/v1/push')
  }

  subscribePush(subscription: PushSubscriptionInput): Promise<PushInfo> {
    return this.request('PUT', '/v1/push/subscription', subscription)
  }

  unsubscribePush(): Promise<PushInfo> {
    return this.request('DELETE', '/v1/push/subscription')
  }

  /** Sends this device a test notification through its push subscription. */
  async testPush(): Promise<void> {
    await this.request('POST', '/v1/push/test')
  }

  settings(): Promise<SettingsResponse> {
    return this.request('GET', '/v1/settings')
  }

  /** Rejects with ApiError 409 when another device changed the settings since `patch.revision`. */
  updateSettings(patch: SettingsPatch): Promise<SettingsResponse> {
    return this.request('PATCH', '/v1/settings', patch)
  }

  /** Hands a provider key to the agent through the server; only its status comes back. */
  setCredential(name: string, value: string): Promise<CredentialStatus> {
    const body: CredentialRequest = { value }
    return this.request('PUT', `/v1/settings/credentials/${encodeURIComponent(name)}`, body)
  }

  deleteCredential(name: string): Promise<CredentialStatus> {
    return this.request('DELETE', `/v1/settings/credentials/${encodeURIComponent(name)}`)
  }

  models(): Promise<ModelsResponse> {
    return this.request('GET', '/v1/models')
  }

  /** Which models an endpoint serves (获取可用模型); a key in the request is used once and not kept. */
  discoverModels(request: ModelDiscoveryRequest): Promise<ModelDiscoveryResponse> {
    return this.request('POST', '/v1/models/discover', request)
  }

  /** GET /v1/papers: the agent's paper library, with its notes and translations. */
  papers(): Promise<PapersResponse> {
    return this.request('GET', '/v1/papers')
  }

  /** GET /v1/papers/:id/pdf: the PDF's bytes. */
  async paperPdf(id: string): Promise<ArrayBuffer> {
    let res: Response
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v1/papers/${encodeURIComponent(id)}/pdf`, { headers: this.auth(), signal: AbortSignal.timeout(120_000) })
    } catch (error) {
      throw new ApiError(0, `连不上服务器：${reason(error)}`)
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as any
      throw new ApiError(res.status, res.status === 404 ? (body?.message === 'the PDF has not arrived yet' ? 'PDF 还在同步，稍等一下再打开。' : '这篇文献不在服务器上了。') : `HTTP ${res.status}`)
    }
    return res.arrayBuffer()
  }

  /** GET /v1/papers/documents/:kind/:name: a note or translation with its Markdown. */
  paperDocument(kind: PaperDocumentKind, name: string): Promise<PaperDocument> {
    return this.request('GET', `/v1/papers/documents/${kind}/${encodeURIComponent(name)}`)
  }

  history(since: number, limit = 200): Promise<HistoryResponse> {
    return this.request('GET', `/v1/history?since=${since}&limit=${limit}`)
  }

  /** POST /v1/attachments: stores a file on the server, to send with a message by id. */
  async uploadAttachment(data: Uint8Array | ArrayBuffer | Blob, name: string, mimeType: string): Promise<Attachment> {
    let res: Response
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v1/attachments?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { ...this.auth(), 'content-type': mimeType || 'application/octet-stream' },
        body: data as BodyInit,
        signal: AbortSignal.timeout(300_000),
      })
    } catch (error) {
      throw new ApiError(0, `连不上服务器：${reason(error)}`)
    }
    const body = (await res.json().catch(() => ({}))) as any
    if (res.status === 404) throw new ApiError(404, '这个服务器还不支持附件，请先更新 circle-gateway。')
    if (res.status === 413) throw new ApiError(413, body?.message ?? '文件太大了。')
    if (!res.ok) throw new ApiError(res.status, body?.message ?? body?.error ?? `HTTP ${res.status}`)
    return body as Attachment
  }

  /** GET /v1/attachments/:id: the file's bytes and type. */
  async attachment(id: string): Promise<{ data: ArrayBuffer; mimeType: string }> {
    let res: Response
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v1/attachments/${encodeURIComponent(id)}`, { headers: this.auth(), signal: AbortSignal.timeout(120_000) })
    } catch (error) {
      throw new ApiError(0, `连不上服务器：${reason(error)}`)
    }
    if (!res.ok) throw new ApiError(res.status, res.status === 404 ? '附件不在服务器上了。' : `HTTP ${res.status}`)
    return { data: await res.arrayBuffer(), mimeType: res.headers.get('content-type') ?? 'application/octet-stream' }
  }

  private auth(): Record<string, string> {
    return this.token ? { authorization: `Bearer ${this.token}` } : {}
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {}
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    let res: Response
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15_000),
      })
    } catch (error) {
      throw new ApiError(0, `连不上服务器：${reason(error)}`)
    }
    const data = (await res.json().catch(() => ({}))) as any
    if (!res.ok) throw new ApiError(res.status, data?.message ?? data?.error ?? `HTTP ${res.status}`)
    return data as T
  }
}
