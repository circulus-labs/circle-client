// The relay against a fake Chrome: what Playwright sees, and what it can never reach.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { refusal } from '../src/policy.js'
import { Relay } from '../src/relay.js'

function fakeChrome({ userTabs = [] } = {}) {
  const windows = new Map([[1, [...userTabs]]]) // window 1 is the user's
  const attached = new Set()
  const commands = []
  let nextTab = 100
  let nextWindow = 10
  const api = {
    product: 'Chrome/158.0.0.0',
    userAgent: 'Mozilla/5.0 Chrome/158.0.0.0',
    attach: async tabId => void attached.add(tabId),
    detach: async tabId => void attached.delete(tabId),
    command: async (target, method, params) => {
      commands.push({ target, method, params })
      if (!attached.has(target.tabId)) throw new Error('not attached')
      if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: `T${target.tabId}`, type: 'page', title: '', url: 'about:blank', browserContextId: 'C1' } }
      return { ok: method }
    },
    openWindow: async () => {
      const windowId = nextWindow++
      const tabId = nextTab++
      windows.set(windowId, [tabId])
      return { windowId, tabId }
    },
    openTab: async windowId => {
      const tabId = nextTab++
      windows.get(windowId).push(tabId)
      return tabId
    },
    closeTab: async tabId => {
      for (const tabs of windows.values()) if (tabs.includes(tabId)) tabs.splice(tabs.indexOf(tabId), 1)
    },
    windowTabs: async windowId => windows.get(windowId),
    moveTab: async (tabId, windowId) => {
      for (const tabs of windows.values()) if (tabs.includes(tabId)) tabs.splice(tabs.indexOf(tabId), 1)
      windows.get(windowId).push(tabId)
    },
    group: async () => {},
  }
  const sent = []
  const relay = new Relay(api, message => sent.push(message.message))
  const reply = id => sent.find(m => m.id === id)
  return { api, relay, sent, reply, attached, commands, windows }
}

test('answers the browser-level handshake Playwright sends', async () => {
  const { relay, reply } = fakeChrome()
  await relay.onCommand({ id: 1, method: 'Browser.getVersion' })
  assert.equal(reply(1).result.product, 'Chrome/158.0.0.0')
  await relay.onCommand({ id: 2, method: 'Target.setAutoAttach', params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } })
  assert.deepEqual(reply(2).result, {})
  await relay.onCommand({ id: 3, method: 'Browser.setDownloadBehavior', params: { behavior: 'deny' } })
  assert.deepEqual(reply(3).result, {})
  await relay.onCommand({ id: 4, method: 'Browser.setDownloadBehavior', params: { behavior: 'allowAndName', downloadPath: '/tmp' } })
  assert.deepEqual(reply(4).result, {}, 'acknowledged, and Chrome\'s own settings left alone')
  await relay.onCommand({ id: 5, method: 'Browser.close' })
  assert.match(reply(5).error.message, /not allowed/)
})

test('new pages open in a Circle window, never next to the user\'s tabs', async () => {
  const { relay, reply, sent, attached, windows } = fakeChrome({ userTabs: [1, 2] })
  await relay.onCommand({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true } })
  assert.equal(attached.size, 0, 'the user\'s tabs are not attached')
  await relay.onCommand({ id: 2, method: 'Target.createTarget', params: { url: 'about:blank' } })
  const { targetId } = reply(2).result
  const event = sent.find(m => m.method === 'Target.attachedToTarget')
  assert.equal(event.params.targetInfo.targetId, targetId)
  assert.equal(windows.get(relay.windowId).length, 1)
  // A second page goes in the same window.
  await relay.onCommand({ id: 3, method: 'Target.createTarget', params: { url: 'https://example.com/' } })
  assert.equal(windows.get(relay.windowId).length, 2)
  assert.deepEqual([...attached].sort(), [...windows.get(relay.windowId)].sort())
  await relay.onCommand({ id: 4, method: 'Target.createTarget', params: { url: 'file:///etc/passwd' } })
  assert.match(reply(4).error.message, /http and https/)
})

test('commands reach the right tab, and cookies and other targets are refused', async () => {
  const { relay, reply, sent, commands } = fakeChrome()
  await relay.onCommand({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true } })
  await relay.onCommand({ id: 2, method: 'Target.createTarget', params: {} })
  const { sessionId } = sent.find(m => m.method === 'Target.attachedToTarget').params
  await relay.onCommand({ id: 3, sessionId, method: 'Page.enable' })
  assert.deepEqual(reply(3), { id: 3, sessionId, result: { ok: 'Page.enable' } })
  for (const [id, method, params] of [
    [4, 'Network.getAllCookies'],
    [5, 'Network.getCookies'],
    [6, 'Storage.getCookies'],
    [7, 'Target.attachToTarget', { targetId: 'T1' }],
    [8, 'Page.navigate', { url: 'chrome://settings' }],
    [9, 'Browser.close'],
  ]) {
    await relay.onCommand({ id, sessionId, method, params })
    assert.ok(reply(id).error, `${method} must be refused`)
  }
  assert.ok(!commands.some(c => /Cookies|attachToTarget|Browser\./.test(c.method)), 'nothing refused reached Chrome')
  await relay.onCommand({ id: 10, sessionId, method: 'Page.navigate', params: { url: 'https://x.com/home' } })
  assert.ok(reply(10).result)
  await relay.onCommand({ id: 11, sessionId: 'nope', method: 'Page.enable' })
  assert.match(reply(11).error.message, /no Circle tab/)
})

test('events carry the tab\'s session; child sessions (iframes) are routed', async () => {
  const { relay, sent, reply, commands } = fakeChrome()
  await relay.onCommand({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true } })
  await relay.onCommand({ id: 2, method: 'Target.createTarget', params: {} })
  const { sessionId } = sent.find(m => m.method === 'Target.attachedToTarget').params
  const tabId = [...relay.tabs.keys()][0]
  relay.onDebuggerEvent({ tabId }, 'Page.loadEventFired', { timestamp: 1 })
  assert.equal(sent.at(-1).sessionId, sessionId)
  relay.onDebuggerEvent({ tabId }, 'Target.attachedToTarget', { sessionId: 'CHILD', targetInfo: { type: 'iframe' } })
  relay.onDebuggerEvent({ tabId, sessionId: 'CHILD' }, 'Runtime.executionContextCreated', {})
  assert.equal(sent.at(-1).sessionId, 'CHILD')
  await relay.onCommand({ id: 3, sessionId: 'CHILD', method: 'Runtime.enable' })
  assert.ok(reply(3).result)
  assert.deepEqual(commands.at(-1).target, { tabId, sessionId: 'CHILD' })
  // Events from tabs Circle does not hold go nowhere.
  const before = sent.length
  relay.onDebuggerEvent({ tabId: 1 }, 'Page.loadEventFired', {})
  assert.equal(sent.length, before)
})

test('popups follow their opener into the Circle window; a tab dragged out is let go', async () => {
  const { relay, sent, attached, windows } = fakeChrome()
  await relay.onCommand({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true } })
  await relay.onCommand({ id: 2, method: 'Target.createTarget', params: {} })
  const opener = [...relay.tabs.keys()][0]
  // A popup Chrome opened in the user's window.
  windows.get(1).push(555)
  await relay.onTabCreated({ id: 555, windowId: 1, openerTabId: opener })
  assert.ok(windows.get(relay.windowId).includes(555))
  assert.ok(attached.has(555))
  // A tab the user opens in their own window is not Circle's.
  await relay.onTabCreated({ id: 556, windowId: 1 })
  assert.ok(!attached.has(556))
  relay.onTabMoved(555, 1)
  assert.ok(!attached.has(555))
  assert.equal(sent.at(-1).method, 'Target.detachedFromTarget')
})

test('release lets go of every tab and tells Playwright', async () => {
  const { relay, sent, attached } = fakeChrome()
  await relay.onCommand({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true } })
  await relay.onCommand({ id: 2, method: 'Target.createTarget', params: {} })
  await relay.onCommand({ id: 3, method: 'Target.createTarget', params: {} })
  await relay.release()
  assert.equal(attached.size, 0)
  assert.equal(sent.filter(m => m.method === 'Target.detachedFromTarget').length, 2)
  // Reconnecting attaches the window's tabs again.
  await relay.onCommand({ id: 4, method: 'Target.setAutoAttach', params: { autoAttach: true } })
  assert.equal(attached.size, 2)
})

test('the policy allows page work and nothing else', () => {
  assert.equal(refusal('Runtime.callFunctionOn', {}), undefined)
  assert.equal(refusal('Accessibility.getFullAXTree', {}), undefined)
  assert.equal(refusal('Input.dispatchMouseEvent', {}), undefined)
  assert.ok(refusal('Storage.clearDataForOrigin', {}))
  assert.ok(refusal('SystemInfo.getInfo', {}))
  assert.ok(refusal('Page.navigate', { url: 'javascript:alert(1)' }))
})
