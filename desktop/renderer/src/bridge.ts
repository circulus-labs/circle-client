// The only way the page talks to the app shell. Electron provides it from src/preload.cjs as
// `window.circle`; another shell (Tauri, a browser build) only has to provide the same shape.
// The page never sees the device credential: the shell runs @circle/client-core.
import type {
  Attachment,
  Binding,
  CardResponse,
  ConnectionStatus,
  ConnectorInfo,
  ConnectResponse,
  DeviceInfo,
  InfoResponse,
  TimelineItem,
  ToolPolicy,
} from '@circle/client-core'

export type { Attachment, Binding, CardResponse, ConnectionStatus, ConnectorInfo, DeviceInfo, InfoResponse, TimelineItem, ToolPolicy }

export interface AppState {
  status: ConnectionStatus
  binding: Binding | null
  items: TimelineItem[]
  defaults: { address: string; deviceName: string }
}

export interface Toast {
  level: 'info' | 'warning' | 'error'
  text: string
}

type Unsubscribe = () => void

export interface CircleBridge {
  platform: string
  state(): Promise<AppState>
  probe(address: string): Promise<{ baseUrl: string; info: InfoResponse; insecure: boolean }>
  pair(address: string, code: string, name: string): Promise<AppState>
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
  setToolPolicy(id: string, tool: string, policy: ToolPolicy): Promise<ConnectorInfo>
  signOut(): Promise<AppState>
  reconnect(): Promise<void>
  onStatus(callback: (status: ConnectionStatus) => void): Unsubscribe
  onItems(callback: (items: TimelineItem[]) => void): Unsubscribe
  onReset(callback: (items: TimelineItem[]) => void): Unsubscribe
  onToast(callback: (toast: Toast) => void): Unsubscribe
  onBinding(callback: (binding: Binding | null) => void): Unsubscribe
}

declare global {
  interface Window {
    circle: CircleBridge
  }
}

export const api: CircleBridge = window.circle

/** Electron prefixes errors thrown across IPC; show only the message. */
export const cleanError = (error: unknown): string =>
  String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
