// Circle desktop, main process. Runs @circle/client-core (connection, history cache,
// credential) so the device credential never reaches the page; the renderer only draws
// what it is sent and turns clicks into calls on the bridge in preload.cjs.
import { app, BrowserWindow, dialog, ipcMain, Notification, powerMonitor, shell } from 'electron'
import { writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { CircleClient, type ApprovalCard, type Attachment, type CardResponse, type TimelineItem } from '@circle/client-core'
import { jsonStore, secretStore } from './storage.js'

const here = dirname(fileURLToPath(import.meta.url))
const log = (line: string) => console.log(`[circle] ${line}`)

app.setName('Circle')
// Separate profiles for development, e.g. CIRCLE_PROFILE=dev (docs/connection-state.md §4).
if (process.env.CIRCLE_PROFILE) app.setPath('userData', `${app.getPath('userData')}-${process.env.CIRCLE_PROFILE}`)
if (process.env.CIRCLE_DEBUG_PORT) app.commandLine.appendSwitch('remote-debugging-port', process.env.CIRCLE_DEBUG_PORT)

const DEFAULT_ADDRESS = process.env.CIRCLE_GATEWAY ?? 'http://127.0.0.1:8080'

let window: BrowserWindow | null = null
let client: CircleClient

const push = (channel: string, payload: unknown) => window?.webContents.send(channel, payload)

function createClient(): CircleClient {
  const userData = app.getPath('userData')
  const c = new CircleClient({
    kv: jsonStore(userData),
    cache: jsonStore(join(userData, 'cache')),
    secrets: secretStore(join(userData, 'secrets'), log),
    openSocket: (url, token) =>
      new WebSocket(url, { headers: { authorization: `Bearer ${token}` }, handshakeTimeout: 10_000 }) as unknown as globalThis.WebSocket,
    client: { name: 'circle-desktop', version: app.getVersion(), platform: process.platform === 'darwin' ? 'macos' : process.platform },
  })
  c.on('status', status => push('status', status))
  c.on('reset', items => {
    push('reset', items)
    updateBadge()
  })
  c.on('items', items => {
    push('items', items)
    notify(items)
    updateBadge()
  })
  c.on('toast', toast => push('toast', toast))
  c.on('binding', binding => push('binding', binding))
  return c
}

// ------------------------------------------------------------------ attention

/** Tells the user about new cards and replies while the window is not in front. */
function notify(items: TimelineItem[]): void {
  if (!Notification.isSupported() || window?.isFocused()) return
  for (const item of items) {
    let body: string | undefined
    if (item.kind === 'card' && item.status === 'open') {
      body = item.card.kind === 'approval' ? `需要你批准：${approvalSubject(item.card)}` : (item.card.questions[0]?.question ?? '需要你选择')
    } else if (item.kind === 'assistant' && Date.now() - item.time < 10_000) {
      body = item.text.slice(0, 140)
    }
    if (!body) continue
    const n = new Notification({ title: 'Circle', body, silent: item.kind === 'assistant' })
    n.on('click', () => showWindow())
    n.show()
  }
}

/** The command for a bash approval, else the tool name. */
function approvalSubject(card: ApprovalCard): string {
  try {
    const args = JSON.parse(card.args ?? '{}')
    if (card.toolName === 'bash' && typeof args?.command === 'string') return args.command.slice(0, 120)
  } catch {
    // arguments that are not JSON: fall back to the tool name
  }
  return card.toolName
}

function updateBadge(): void {
  const open = client.items().filter(i => i.kind === 'card' && i.status === 'open').length
  app.setBadgeCount(open)
}

function showWindow(): void {
  if (!window) return createWindow()
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

// ------------------------------------------------------------------ bridge

const state = () => ({
  status: client.status,
  binding: client.binding,
  items: client.items(),
  defaults: { address: DEFAULT_ADDRESS, deviceName: defaultDeviceName() },
})

/** Attachments the page passes back to send(): only the fields core needs, checked. */
function attachmentList(value: unknown): Attachment[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error('attachments must be a list')
  return value.map(a => {
    if (typeof a?.id !== 'string' || typeof a?.name !== 'string' || typeof a?.mimeType !== 'string' || typeof a?.size !== 'number') throw new Error('bad attachment')
    return { id: a.id, name: a.name, mimeType: a.mimeType, size: a.size, kind: a.kind === 'image' ? 'image' : 'file' }
  })
}

function defaultDeviceName(): string {
  const host = hostname().replace(/\.local$/, '')
  return host ? `${host}（桌面）` : 'Circle 桌面'
}

ipcMain.handle('state', () => state())
ipcMain.handle('probe', (_e, address: string) => client.probe(String(address)))
ipcMain.handle('pair', async (_e, address: string, code: string, name: string) => {
  await client.pair(String(address), String(code), String(name))
  return state()
})
ipcMain.handle('send', (_e, text: string, attachments: unknown) => client.send(String(text), attachmentList(attachments)))
ipcMain.handle('upload', (_e, data: unknown, name: string, type: string) => {
  if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) throw new Error('not a file')
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  return client.uploadAttachment(bytes, String(name), String(type ?? ''))
})
ipcMain.handle('attachment', async (_e, id: string) => {
  const { data, mimeType } = await client.attachmentData(String(id))
  return { data, mimeType }
})
ipcMain.handle('save-attachment', async (_e, id: string, name: string) => {
  const options = { defaultPath: join(app.getPath('downloads'), String(name).replace(/[\\/]/g, '_')) }
  const picked = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
  if (picked.canceled || !picked.filePath) return false
  const { data } = await client.attachmentData(String(id))
  await writeFile(picked.filePath, new Uint8Array(data))
  return true
})
ipcMain.handle('answer', (_e, cardId: string, response: CardResponse) => client.answer(String(cardId), response))
ipcMain.handle('abort', () => client.abort())
ipcMain.handle('devices', () => client.devices())
ipcMain.handle('revoke', (_e, id: string) => client.revoke(String(id)))
ipcMain.handle('connectors', () => client.connectors())
ipcMain.handle('connect-connector', async (_e, id: string) => {
  const started = await client.connectConnector(String(id))
  // Only ever hand the system browser an https consent page from the server.
  if (new URL(started.url).protocol !== 'https:') throw new Error('服务器给的授权地址不安全，没有打开。')
  await shell.openExternal(started.url)
  return started
})
ipcMain.handle('disconnect-connector', (_e, id: string) => client.disconnectConnector(String(id)))
ipcMain.handle('set-tool-policy', (_e, id: string, tool: string, policy: string) => {
  if (policy !== 'allow' && policy !== 'ask' && policy !== 'deny') throw new Error(`unknown policy ${policy}`)
  return client.setToolPolicy(String(id), String(tool), policy)
})
ipcMain.handle('sign-out', async () => {
  await client.signOut()
  return state()
})
ipcMain.handle('reconnect', () => client.reconnectNow())

// ------------------------------------------------------------------ window

function createWindow(): void {
  window = new BrowserWindow({
    width: 1000,
    height: 800,
    minWidth: 420,
    minHeight: 520,
    title: 'Circle',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: '#f6f5f2',
    webPreferences: {
      preload: join(here, '../src/preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.on('closed', () => {
    window = null
  })
  void window.loadFile(join(here, '../renderer/index.html'))
}

if (!app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', () => showWindow())

app.whenReady().then(async () => {
  client = createClient()
  createWindow()
  await client.start()
  // After sleep or a network change the socket may be dead without anyone noticing yet.
  powerMonitor.on('resume', () => client.reconnectNow())
  app.on('activate', () => showWindow())
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => client?.stop())
