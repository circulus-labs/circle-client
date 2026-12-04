// Circle's Chrome extension: lets the Circle agent use this Chrome, in a window of its own.
//
//   Chrome tab ⇄ chrome.debugger ⇄ Relay (relay.js) ⇄ native messaging ⇄ Circle.app ⇄ the agent
//
// The link only comes up when the Circle desktop app is running and the user has turned "我的
// Chrome" on there; the app answers the native host. See circle-docs/chrome-extension.md.
import { Relay } from './relay.js'

const HOST = 'top.circulus.chrome_host'
const VERSION = chrome.runtime.getManifest().version

let port
/** 'off' | 'connecting' | 'connected'; `error` says why it is not connected. */
let status = { state: 'off' }
/** The user stopped Circle (the "cancel" on Chrome's debugging bar, or the popup): stay off until they connect again. */
let paused = false

const log = (...args) => console.log('[circle]', ...args)

function setStatus(next) {
  status = next
  void chrome.storage.session.set({ status }).catch(() => {})
  void chrome.action.setBadgeText({ text: status.state === 'connected' ? 'on' : '' }).catch(() => {})
}

// ------------------------------------------------------------------ the browser, for the relay

let groupId
async function group(windowId, tabIds) {
  if (groupId !== undefined) {
    try {
      const existing = await chrome.tabGroups.get(groupId)
      if (existing.windowId === windowId) return void (await chrome.tabs.group({ groupId, tabIds }))
    } catch {
      // gone
    }
  }
  groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } })
  await chrome.tabGroups.update(groupId, { title: 'Circle', color: 'blue', collapsed: false })
}

const api = {
  product: `Chrome/${/Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? '0'}`,
  userAgent: navigator.userAgent,
  attach: tabId => chrome.debugger.attach({ tabId }, '1.3'),
  detach: tabId => chrome.debugger.detach({ tabId }),
  command: (target, method, params) => chrome.debugger.sendCommand(target, method, params),
  async openWindow(url) {
    const created = await chrome.windows.create({ url, focused: false, type: 'normal', width: 1280, height: 900 })
    await chrome.storage.local.set({ windowId: created.id })
    return { windowId: created.id, tabId: created.tabs[0].id }
  },
  openTab: async (windowId, url) => (await chrome.tabs.create({ windowId, url, active: true })).id,
  closeTab: tabId => chrome.tabs.remove(tabId),
  async windowTabs(windowId) {
    try {
      return (await chrome.windows.get(windowId, { populate: true })).tabs.map(t => t.id)
    } catch {
      return undefined
    }
  },
  moveTab: (tabId, windowId) => chrome.tabs.move(tabId, { windowId, index: -1 }),
  group,
}

const relay = new Relay(api, message => port?.postMessage(message), { log })

// A service worker restart forgets the window; the id survives in storage.
const restored = chrome.storage.local.get('windowId').then(({ windowId }) => {
  if (typeof windowId === 'number' && relay.windowId === undefined) relay.windowId = windowId
})

chrome.debugger.onEvent.addListener((source, method, params) => relay.onDebuggerEvent(source, method, params))
chrome.debugger.onDetach.addListener((source, reason) => {
  relay.onDebuggerDetach(source)
  // The user pressed "Cancel" on Chrome's "Circle is debugging this browser" bar: stop Circle.
  if (reason === 'canceled_by_user') disconnect('你在 Chrome 里停止了 Circle')
})
chrome.tabs.onCreated.addListener(tab => void relay.onTabCreated(tab))
chrome.tabs.onRemoved.addListener(tabId => relay.onTabRemoved(tabId))
chrome.tabs.onAttached.addListener((tabId, info) => relay.onTabMoved(tabId, info.newWindowId))

// ------------------------------------------------------------------ the link to Circle

async function connect() {
  if (port || paused) return
  await restored
  setStatus({ state: 'connecting' })
  let opened
  try {
    opened = chrome.runtime.connectNative(HOST)
  } catch (error) {
    return setStatus({ state: 'off', error: String(error?.message ?? error) })
  }
  port = opened
  opened.onMessage.addListener(message => {
    if (port !== opened) return
    switch (message?.type) {
      case 'ready':
        setStatus({ state: 'connected', agent: message.agent })
        break
      case 'cdp':
        void relay.onCommand(message.message ?? {})
        break
      case 'release':
        void relay.release()
        break
      case 'error':
        setStatus({ state: 'off', error: message.message ?? message.code })
        break
    }
  })
  opened.onDisconnect.addListener(() => {
    if (port !== opened) return
    port = undefined
    const why = chrome.runtime.lastError?.message
    void relay.release()
    // An error the app sent before closing says more than Chrome's "host exited".
    const error = status.state === 'off' && status.error ? status.error : why ? hostError(why) : 'Circle 断开了连接'
    setStatus({ state: 'off', error })
  })
  opened.postMessage({ type: 'hello', version: VERSION, product: api.product, userAgent: api.userAgent })
}

function hostError(message) {
  if (/not found/i.test(message)) return '没有找到 Circle 桌面 App（请先安装并打开 Circle）'
  if (/exited/i.test(message)) return 'Circle 桌面 App 没有在运行，或者没有打开「我的 Chrome」'
  return message
}

function disconnect(reason) {
  paused = true
  const open = port
  port = undefined
  open?.disconnect()
  void relay.release()
  setStatus({ state: 'off', error: reason })
}

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.type === 'connect') {
    paused = false
    void connect().then(() => reply(status))
    return true
  }
  if (message?.type === 'disconnect') {
    disconnect('已断开')
    reply(status)
  }
  if (message?.type === 'status') reply(status)
  return false
})

// Try when Chrome starts and every minute after: the app may start later.
chrome.alarms.create('circle-connect', { periodInMinutes: 1 })
chrome.alarms.onAlarm.addListener(alarm => alarm.name === 'circle-connect' && void connect())
chrome.runtime.onStartup.addListener(() => void connect())
chrome.runtime.onInstalled.addListener(() => void connect())
void connect()
