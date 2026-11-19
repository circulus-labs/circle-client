// Electron main process. Owns the agent connection (so the bearer token never reaches the page),
// the settings, and the locally persisted transcript; the renderer only draws what it is sent.

import { app, BrowserWindow, ipcMain, safeStorage, shell } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AgentClient } from './agent-client.js'
import { readEnvFile } from './env-file.js'
import { DEFAULT_MODEL_REF } from './model-ref.js'
import { Transcript } from './transcript.js'

const here = dirname(fileURLToPath(import.meta.url))
app.setName('Circle Dev')
if (process.env.CIRCLE_DEV_DEBUG_PORT) app.commandLine.appendSwitch('remote-debugging-port', process.env.CIRCLE_DEV_DEBUG_PORT)

// Defaults come from circle-agent/.env so a fresh checkout connects to `docker compose up` as is.
const envFile = resolve(process.env.CIRCLE_ENV_FILE ?? join(here, '../../../circle-agent/.env'))
const env = { ...readEnvFile(envFile), ...process.env }
const defaults = {
  url: env.CIRCLE_AGENT_URL || `ws://127.0.0.1:${env.HOST_PORT || 8787}/v1/dsh`,
  model: env.CIRCLE_MODEL || DEFAULT_MODEL_REF,
  session: env.CIRCLE_SESSION || 'main',
}

const userDir = () => app.getPath('userData')
const settingsPath = () => join(userDir(), 'settings.json')
const transcriptPath = session => join(userDir(), 'transcripts', `${encodeURIComponent(session)}.json`)

const readJson = (path, fallback) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return fallback
  }
}
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 1))
}

let saved = {}
let window = null
let client = null
let transcript = new Transcript()
let saveTimer = null

const settings = () => ({ ...defaults, ...saved.values })

function token() {
  if (saved.token) {
    try {
      const bytes = Buffer.from(saved.token.data, 'base64')
      return saved.token.encrypted ? safeStorage.decryptString(bytes) : bytes.toString('utf8')
    } catch {
      return ''
    }
  }
  return env.CIRCLE_AGENT_TOKEN ?? ''
}

function publicSettings() {
  return {
    ...settings(),
    tokenSource: saved.token ? 'saved' : env.CIRCLE_AGENT_TOKEN ? 'env' : 'none',
    envFile,
  }
}

const push = (channel, payload) => window?.webContents.send(channel, payload)

function changed(items) {
  if (items.length === 0) return
  push('items', items)
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => writeJson(transcriptPath(settings().session), transcript.toJSON()), 300)
}

function connect() {
  client?.stop()
  const { url, model, session } = settings()
  transcript = new Transcript(readJson(transcriptPath(session), []))
  push('reset', state())
  client = new AgentClient({ url, token: token(), modelRef: model, sessionId: session })
  client.on('status', status => push('status', status))
  client.on('connected', () => changed(transcript.expirePending()))
  client.on('frame', frame => changed(transcript.applyFrame(frame, session)))
  client.start()
}

const state = () => ({
  settings: publicSettings(),
  status: client?.state ?? { connection: 'idle', agent: 'idle' },
  items: transcript.list(),
})

ipcMain.handle('state', () => state())

ipcMain.handle('send', async (_event, text) => {
  const body = String(text ?? '').trim()
  if (!body) return
  const result = await client.send(body)
  // Show the message right away; the matching user/message event later merges into it.
  if (result?.kind === 'prompt' && result.messageId) {
    const item = transcript.get(`msg:${result.messageId}`)
    if (!item) changed([transcript.upsert(`msg:${result.messageId}`, { kind: 'user', text: body, pending: true })])
  } else if (result?.kind === 'command') {
    changed([transcript.notice(`命令已执行：${body}`)])
  }
  return result
})

ipcMain.handle('answer', (_event, key, result) => {
  const item = transcript.get(key)
  if (!item || item.status !== 'pending') throw new Error('这张卡片已经失效')
  client.respond(item.rpcId, result)
  changed([transcript.upsert(key, { status: result?.cancelled || result?.outcome === 'rejected' ? 'declined' : 'answered', answer: result })])
})

ipcMain.handle('settings', (_event, next) => {
  const values = {
    url: String(next.url || defaults.url).trim(),
    model: String(next.model || defaults.model).trim(),
    session: String(next.session || defaults.session).trim(),
  }
  saved = { ...saved, values }
  if (next.clearToken) delete saved.token
  else if (next.token) {
    const encrypted = safeStorage.isEncryptionAvailable()
    const bytes = encrypted ? safeStorage.encryptString(next.token) : Buffer.from(next.token, 'utf8')
    saved.token = { encrypted, data: bytes.toString('base64') }
  }
  writeJson(settingsPath(), saved)
  connect()
  return state()
})

ipcMain.handle('reconnect', () => connect())

ipcMain.handle('clear', () => {
  transcript = new Transcript()
  writeJson(transcriptPath(settings().session), [])
  push('reset', state())
})

function createWindow() {
  window = new BrowserWindow({
    width: 980,
    height: 780,
    minWidth: 420,
    minHeight: 480,
    title: 'Circle Dev',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: '#f6f5f2',
    webPreferences: {
      preload: join(here, 'preload.cjs'),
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

// agent-host serves one connection at a time, so a second app instance would knock this one off.
if (!app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', () => {
  if (!window) return
  if (window.isMinimized()) window.restore()
  window.focus()
})

app.whenReady().then(() => {
  saved = readJson(settingsPath(), {})
  createWindow()
  connect()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  clearTimeout(saveTimer)
  writeJson(transcriptPath(settings().session), transcript.toJSON())
  client?.stop()
})
