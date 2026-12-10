// The only way the UI talks to the platform. The Tauri shell (shell.ts) implements it on top
// of @circle/client-core; another shell (a browser build, mobile) only has to provide the same
// shape. Components import `api` and never touch Tauri or core directly.
import type {
  Account,
  AccountProfile,
  AccountRules,
  Attachment,
  Binding,
  CardResponse,
  ConnectionStatus,
  ConnectorInfo,
  ConnectorTool,
  ConnectorFinished,
  OAuthClientFile,
  MailWatchRequest,
  PluginInfo,
  PluginKey,
  ConnectResponse,
  CredentialStatus,
  CustomProvider,
  DeviceInfo,
  Feature,
  FeedItem,
  FeedPatch,
  FeedsResponse,
  FeedState,
  InfoResponse,
  ModelInfo,
  ModelSettings,
  ModelsResponse,
  ModelDiscoveryRequest,
  ModelDiscoveryResponse,
  ModelEntry,
  ProviderOverride,
  RetryMode,
  Paper,
  PaperDocument,
  PaperDocumentInfo,
  PaperDocumentKind,
  PapersResponse,
  ProviderInfo,
  ReasoningEffort,
  Reminder,
  ReminderInput,
  ReminderRepeat,
  CredentialAnswer,
  CredentialAnswerResponse,
  CredentialCard,
  SecretInfo,
  SecretInput,
  SecretPolicy,
  BrowserViewMessage,
  BrowserClientMessage,
  BrowserInput,
  BrowserCard,
  BrowserProvider,
  BrowserProviderInfo,
  SettingsPatch,
  SettingsResponse,
  TimelineItem,
  ToolPolicy,
  ExtensionInfo,
  ExtensionInstallRequest,
  ExtensionsResponse,
  ContextReport,
  ContextSettings,
  ExtensionKind,
  ExtensionSource,
} from '@circle/client-core'

export type {
  Account,
  AccountProfile,
  AccountRules,
  Attachment,
  Binding,
  CardResponse,
  ConnectionStatus,
  ConnectorInfo,
  ConnectorTool,
  PluginInfo,
  PluginKey,
  CredentialStatus,
  CustomProvider,
  DeviceInfo,
  Feature,
  FeedItem,
  FeedPatch,
  FeedsResponse,
  FeedState,
  InfoResponse,
  ModelInfo,
  ModelSettings,
  ModelsResponse,
  ModelDiscoveryRequest,
  ModelDiscoveryResponse,
  ModelEntry,
  ProviderOverride,
  RetryMode,
  Paper,
  PaperDocument,
  PaperDocumentInfo,
  PaperDocumentKind,
  PapersResponse,
  ProviderInfo,
  ReasoningEffort,
  Reminder,
  ReminderInput,
  ReminderRepeat,
  CredentialAnswer,
  CredentialAnswerResponse,
  CredentialCard,
  SecretInfo,
  SecretInput,
  SecretPolicy,
  BrowserViewMessage,
  BrowserClientMessage,
  BrowserInput,
  BrowserCard,
  BrowserProvider,
  BrowserProviderInfo,
  SettingsPatch,
  SettingsResponse,
  TimelineItem,
  ToolPolicy,
  ExtensionInfo,
  ExtensionInstallRequest,
  ExtensionKind,
  ExtensionSource,
  ContextReport,
  ContextSettings,
}

export interface AppState {
  status: ConnectionStatus
  binding: Binding | null
  items: TimelineItem[]
  defaults: { address: string; deviceName: string; accountServer: string; localAgent: boolean }
  /** The signed-in Circle account (circle-server), separate from the agent connection. */
  account: Account | null
  /** The server's optional features (they pick the sidebar's panels). */
  features: Feature[]
  reminders: Reminder[]
  /** The agent's paper library (the 文献 panel). */
  papers: PapersResponse
  /** The 动态 feed (the items loaded so far and the agent's work on it). */
  feeds: FeedsResponse
}

export interface Toast {
  level: 'info' | 'warning' | 'error'
  text: string
}

type Unsubscribe = () => void
export type BrowserWatch = { stop: () => void; send: (message: BrowserClientMessage) => void }
/** This app's end of Circle's Chrome extension (macOS app): whether it lets the extension link. */
export type ChromeLinkStatus = { enabled: boolean; connected: boolean; product?: string }

/**
 * Web Push in a browser (the web app): system notifications for due reminders and mail alerts
 * with no Circle page open. `unsupported` says why not: not https, an iPhone/iPad page that is not
 * on the home screen, a browser without push, or an agent too old for it.
 */
export type PushState =
  | { kind: 'unsupported'; reason: 'insecure' | 'ios-home-screen' | 'browser' | 'server' }
  | { kind: 'denied' }
  | { kind: 'off' }
  | { kind: 'on' }

export interface PushControl {
  state(): Promise<PushState>
  /** Call straight from a click: the browser asks for permission then, never before. */
  enable(): Promise<PushState>
  disable(): Promise<PushState>
  /** Sends this device a test notification through the push service. */
  test(): Promise<void>
}

/** A tab in the platform's own tab bar (iOS: a native Liquid Glass bar over the page). */
export interface NativeTab {
  id: string
  label: string
  /** SF Symbol name. */
  symbol: string
  badge?: number
}

/** The platform draws the panel switcher itself; the page hides its CSS bar while this works. */
export interface NativeTabs {
  /** An empty list removes the bar. Rejects if the platform cannot show it. */
  set(tabs: NativeTab[], selected: string): Promise<void>
  onSelect(callback: (id: string) => void): Unsubscribe
}

export interface CircleBridge {
  platform: string
  /** The Mac app that brings its own agent: this window is bound to it for good. */
  hasLocalAgent: boolean
  /** Present where the platform has a native tab bar (iOS). */
  nativeTabs?: NativeTabs
  state(): Promise<AppState>
  probe(address: string): Promise<{ baseUrl: string; info: InfoResponse; insecure: boolean }>
  pair(address: string, code: string, name: string): Promise<AppState>
  /** Plan B: what a circle://pair code says (relay, agent fingerprint), before using it. */
  inspectPairingCode(code: string): Promise<{ gateway: string; fingerprint: string }>
  /** Plan B: pair end-to-end through the relay with a code from the agent. */
  pairE2E(code: string, name: string): Promise<AppState>
  /** Plan B: a one-time code for adding another device. */
  pairingCode(): Promise<{ code: string; fingerprint: string; expiresAt: number }>
  send(text: string, attachments: Attachment[]): Promise<string>
  upload(data: ArrayBuffer, name: string, type: string): Promise<Attachment>
  attachment(id: string): Promise<{ data: ArrayBuffer; mimeType: string }>
  saveAttachment(id: string, name: string): Promise<boolean>
  answer(cardId: string, response: CardResponse): Promise<void>
  abort(): Promise<void>
  devices(): Promise<DeviceInfo[]>
  revoke(id: string): Promise<void>
  connectors(): Promise<ConnectorInfo[]>
  connect(id: string): Promise<ConnectResponse>
  disconnect(id: string): Promise<void>
  importOAuthClient(id: string, file: OAuthClientFile): Promise<ConnectorInfo>
  removeOAuthClient(id: string): Promise<ConnectorInfo>
  setConnectorWatch(id: string, body: MailWatchRequest): Promise<ConnectorInfo>
  finishConnect(id: string, url: string): Promise<ConnectorFinished>
  setToolPolicy(id: string, tool: string, policy: ToolPolicy): Promise<ConnectorInfo>
  /** Connects a token connector (GitHub, Notion, Hugging Face) with the user's own personal token. */
  setConnectorToken(id: string, token: string): Promise<ConnectorInfo>
  /** Compact the conversation now (the composer's /compact). */
  compact(): Promise<{ text: string }>
  /** Settings → 上下文: the last request's breakdown, and USER.md. */
  contextReport(): Promise<ContextReport>
  memory(): Promise<{ text: string }>
  saveMemory(text: string): Promise<{ text: string }>
  /** Plugin and connector packages the user installed (feature `extensions`). */
  extensions(): Promise<ExtensionsResponse>
  installExtension(request: ExtensionInstallRequest): Promise<ExtensionInfo>
  setExtensionEnabled(id: string, enabled: boolean): Promise<ExtensionInfo>
  removeExtension(id: string): Promise<void>
  plugins(): Promise<PluginInfo[]>
  setPluginEnabled(id: string, enabled: boolean): Promise<PluginInfo>
  setPluginToolPolicy(id: string, tool: string, policy: ToolPolicy): Promise<PluginInfo>
  setPluginKey(id: string, name: string, value: string): Promise<PluginInfo>
  deletePluginKey(id: string, name: string): Promise<PluginInfo>
  createReminder(input: ReminderInput): Promise<Reminder>
  updateReminder(id: string, patch: ReminderInput): Promise<Reminder>
  deleteReminder(id: string): Promise<void>
  /** 立即开始: the agent runs a task now (feature "tasks"). */
  runReminder(id: string): Promise<Reminder>
  /** 动态 (feature "feeds"). */
  refreshFeeds(): Promise<void>
  loadMoreFeeds(): Promise<void>
  patchFeedItem(id: string, patch: FeedPatch): Promise<FeedItem | undefined>
  /** The user opened an item (sent once, quietly; the agent learns what the user reads). */
  markFeedOpened(id: string): void
  feedImage(id: string): Promise<{ data: ArrayBuffer; mimeType: string }>
  settings(): Promise<SettingsResponse>
  updateSettings(patch: SettingsPatch): Promise<SettingsResponse>
  setCredential(name: string, value: string): Promise<CredentialStatus>
  deleteCredential(name: string): Promise<CredentialStatus>
  models(): Promise<ModelsResponse>
  discoverModels(request: ModelDiscoveryRequest): Promise<ModelDiscoveryResponse>
  /** Site credentials (feature "secrets"); values go in, never come back. */
  secrets(): Promise<SecretInfo[]>
  createSecret(input: SecretInput): Promise<SecretInfo>
  setSecret(id: string, input: SecretInput): Promise<SecretInfo>
  deleteSecret(id: string): Promise<void>
  /** Answers a credential card: the login goes to the agent's browserd, the card closes with its handle. */
  answerCredential(cardId: string, answer: CredentialAnswer): Promise<CredentialAnswerResponse>
  /**
   * The agent's browser, live (feature "browser"), until `stop`. `send` carries the user's input
   * on it (feature "browser-input"); closing the view hands the browser back to the agent.
   */
  watchBrowser(onMessage: (message: BrowserViewMessage) => void, onClose: () => void): BrowserWatch
  /** Which browser the agent uses (feature "browser-link"): its own, or the user's Chrome. */
  browserProvider(): Promise<BrowserProviderInfo>
  setBrowserProvider(provider: BrowserProvider): Promise<BrowserProviderInfo>
  /** Present in the web app: Web Push (Settings → 通知). */
  push?: PushControl
  /** Present in the macOS app: the native end of Circle's Chrome extension on this computer. */
  chromeLink?: { status(): Promise<ChromeLinkStatus>; setEnabled(enabled: boolean): Promise<void> }
  paperPdf(id: string): Promise<ArrayBuffer>
  paperDocument(kind: PaperDocumentKind, name: string): Promise<PaperDocument>
  signOut(): Promise<AppState>
  /** Circle account, step 1 of registration: circle-server emails a 6-digit code. */
  accountRegister(server: string, email: string, password: string, invite: string): Promise<Account | null>
  /** What registering at that server needs. */
  accountRules(server: string): Promise<AccountRules>
  /**
   * The agent bundled with this app (macOS): starts it and pairs this window with it. No account.
   * `onStep` says what is happening.
   */
  connectLocalAgent(deviceName: string, onStep: (step: string) => void): Promise<AppState>
  /** A circle://pair link opened from outside the app; also called at once when one is waiting. */
  onPairingLink(callback: (code: string) => void): Unsubscribe
  clearPairingLink(): void
  /** A native yes/no dialog. The webview's window.confirm shows nothing on iOS and answers no. */
  confirm?: (message: string) => Promise<boolean>
  /** A native notice with one button, for the same reason. */
  alert?: (message: string) => Promise<void>
  /** Phones: reads one QR code with the camera. */
  scanner?: { scan(): Promise<string>; cancel(): Promise<void> }
  /** Step 2: the emailed code creates the account and signs in. */
  accountVerify(code: string): Promise<Account>
  accountLogin(server: string, email: string, password: string): Promise<Account>
  /** The account as the server sees it now (also checks the session still works). */
  accountProfile(): Promise<AccountProfile>
  /** Signs this device out of the account; the agent connection is not touched. */
  accountLogout(): Promise<void>
  /** Signs every device out of the account. */
  accountLogoutAll(): Promise<void>
  onAccount(callback: (account: Account | null) => void): Unsubscribe
  reconnect(): Promise<void>
  onStatus(callback: (status: ConnectionStatus) => void): Unsubscribe
  onItems(callback: (items: TimelineItem[]) => void): Unsubscribe
  onReset(callback: (items: TimelineItem[]) => void): Unsubscribe
  onToast(callback: (toast: Toast) => void): Unsubscribe
  onBinding(callback: (binding: Binding | null) => void): Unsubscribe
  onFeatures(callback: (features: Feature[]) => void): Unsubscribe
  onReminders(callback: (reminders: Reminder[]) => void): Unsubscribe
  /** Model settings changed on the server (another device, a config import, a rollback). */
  onSettings(callback: (settings: ModelSettings & { lastError?: string }) => void): Unsubscribe
  onPapers(callback: (papers: PapersResponse) => void): Unsubscribe
  onFeeds(callback: (feeds: FeedsResponse) => void): Unsubscribe
}

/** Set once at startup by installBridge(), before the UI renders. */
export let api: CircleBridge

export function installBridge(bridge: CircleBridge): void {
  api = bridge
}

/** Asks before a destructive action: the native dialog where there is one, else the browser's. */
export const ask = (message: string): Promise<boolean> => (api.confirm ? api.confirm(message) : Promise.resolve(window.confirm(message)))

/** Tells the user something that needs an OK. */
export const tell = (message: string): Promise<void> => (api.alert ? api.alert(message) : Promise.resolve(window.alert(message)))

/** The message of an error (Tauri commands reject with plain strings). */
export const cleanError = (error: unknown): string => String((error as Error)?.message ?? error).replace(/^Error: /, '')
