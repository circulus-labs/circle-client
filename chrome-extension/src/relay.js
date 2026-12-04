// The browser-level CDP endpoint Playwright (in Circle's browserd) connects to, made of the tabs
// in the Circle window. chrome.debugger attaches to one tab at a time, so this answers the
// browser-level Target.* / Browser.* commands itself, gives each Circle tab a session id, and
// forwards everything else to that tab after checking it against policy.js.
//
// Only tabs in the Circle window are ever attached; the user's own tabs are never seen. A tab the
// user drags out of the window is detached at once.
//
// The approach follows Playwright's own extension relay (packages/playwright-core/src/tools/mcp/
// browserModel.ts, Apache-2.0); the code here is written for Circle.
//
// `api` is the browser, injected so tests can fake it (see background.js for the real one):
//   attach(tabId), detach(tabId), command({ tabId, sessionId? }, method, params) -> result
//   openWindow(url) -> { windowId, tabId }, openTab(windowId, url) -> tabId, closeTab(tabId)
//   windowTabs(windowId) -> tabId[] | undefined (undefined: no such window)
//   moveTab(tabId, windowId), group(windowId, tabIds)
//   product, userAgent
// `send(message)` goes to browserd, as { type: 'cdp', message } link frames.
import { allowedUrl, refusal } from './policy.js'

const BROWSER_TARGET = 'circle-browser'

export class Relay {
  constructor(api, send, { log = () => {} } = {}) {
    this.api = api
    this.send = send
    this.log = log
    /** tabId -> { sessionId, targetId, targetInfo, children: Set<string> } */
    this.tabs = new Map()
    this.windowId = undefined
    this.autoAttach = false
    this.next = 1
  }

  emit(message) {
    this.send({ type: 'cdp', message })
  }

  /** One CDP message from Playwright. */
  async onCommand({ id, sessionId, method, params }) {
    try {
      const result = sessionId ? await this.tabCommand(sessionId, method, params) : await this.browserCommand(method, params ?? {})
      this.emit({ id, ...(sessionId ? { sessionId } : {}), result: result ?? {} })
    } catch (error) {
      this.emit({ id, ...(sessionId ? { sessionId } : {}), error: { code: -32000, message: String(error?.message ?? error) } })
    }
  }

  async browserCommand(method, params) {
    switch (method) {
      case 'Browser.getVersion':
        return { protocolVersion: '1.3', product: this.api.product, revision: '', userAgent: this.api.userAgent, jsVersion: '' }
      case 'Browser.setDownloadBehavior':
        // Playwright asks on connect. The user's download settings are theirs: acknowledged and
        // left alone, so a download goes through Chrome's own, visible download flow.
        return {}
      case 'Target.setAutoAttach':
        this.autoAttach = Boolean(params.autoAttach)
        if (this.autoAttach) await this.attachWindow()
        return {}
      case 'Target.setDiscoverTargets':
        return {}
      case 'Target.getTargetInfo':
        return { targetInfo: { targetId: BROWSER_TARGET, type: 'browser', title: '', url: '', attached: true, canAccessOpener: false } }
      case 'Target.getTargets':
        return { targetInfos: [...this.tabs.values()].map(t => ({ ...t.targetInfo, attached: true })) }
      case 'Target.createTarget':
        return this.createTarget(params.url)
      case 'Target.closeTarget': {
        const tab = this.byTarget(params.targetId)
        if (!tab) return { success: false }
        await this.api.closeTab(tab)
        return { success: true }
      }
      case 'Target.activateTarget':
        return {}
      default:
        throw new Error(`${method} is not allowed in Circle's Chrome link`)
    }
  }

  async tabCommand(sessionId, method, params) {
    let tabId
    let child
    for (const [id, tab] of this.tabs) {
      if (tab.sessionId === sessionId) tabId = id
      else if (tab.children.has(sessionId)) {
        tabId = id
        child = sessionId
      }
      if (tabId !== undefined) break
    }
    if (tabId === undefined) throw new Error(`no Circle tab has session ${sessionId}`)
    const why = refusal(method, params)
    if (why) {
      this.log(`refused ${method}`)
      throw new Error(why)
    }
    return this.api.command({ tabId, ...(child ? { sessionId: child } : {}) }, method, params ?? {})
  }

  byTarget(targetId) {
    for (const [tabId, tab] of this.tabs) if (tab.targetId === targetId) return tabId
    return undefined
  }

  /** The Circle window, if it is still open. */
  async circleTabs() {
    if (this.windowId === undefined) return undefined
    const tabs = await this.api.windowTabs(this.windowId)
    if (!tabs) this.windowId = undefined
    return tabs
  }

  async attachWindow() {
    const tabs = (await this.circleTabs()) ?? []
    for (const tabId of tabs) await this.attach(tabId).catch(error => this.log(`attach ${tabId}: ${error.message}`))
  }

  async createTarget(url = 'about:blank') {
    if (!allowedUrl(url)) throw new Error('Circle only opens http and https pages in your Chrome')
    let tabId
    if ((await this.circleTabs()) === undefined) {
      const opened = await this.api.openWindow(url)
      this.windowId = opened.windowId
      tabId = opened.tabId
    } else {
      tabId = await this.api.openTab(this.windowId, url)
    }
    await this.api.group(this.windowId, [tabId]).catch(() => {})
    const tab = await this.attach(tabId)
    return { targetId: tab.targetId }
  }

  async attach(tabId) {
    const known = this.tabs.get(tabId)
    if (known) return known
    await this.api.attach(tabId)
    const { targetInfo } = await this.api.command({ tabId }, 'Target.getTargetInfo', {})
    const tab = { sessionId: `circle-tab-${this.next++}`, targetId: targetInfo.targetId, targetInfo, children: new Set() }
    this.tabs.set(tabId, tab)
    if (this.autoAttach) this.emit({ method: 'Target.attachedToTarget', params: { sessionId: tab.sessionId, targetInfo: { ...targetInfo, attached: true }, waitingForDebugger: false } })
    return tab
  }

  /** Forgets a tab (closed, moved out, or detached); tells Playwright it is gone. */
  forget(tabId) {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    this.tabs.delete(tabId)
    this.emit({ method: 'Target.detachedFromTarget', params: { sessionId: tab.sessionId, targetId: tab.targetId } })
  }

  // ------------------------------------------------------------------ browser events

  onDebuggerEvent(source, method, params) {
    const tab = this.tabs.get(source.tabId)
    if (!tab) return
    if (method === 'Target.attachedToTarget' && params?.sessionId) tab.children.add(params.sessionId)
    if (method === 'Target.detachedFromTarget' && params?.sessionId) tab.children.delete(params.sessionId)
    this.emit({ sessionId: source.sessionId || tab.sessionId, method, params })
  }

  onDebuggerDetach(source) {
    this.forget(source.tabId)
  }

  /** A new tab: a page in a Circle tab opened it, or it was opened in the Circle window. */
  async onTabCreated(tab) {
    if (this.windowId === undefined || this.tabs.has(tab.id)) return
    const opener = tab.openerTabId !== undefined ? this.tabs.get(tab.openerTabId) : undefined
    if (tab.windowId !== this.windowId && !opener) return
    try {
      if (tab.windowId !== this.windowId) await this.api.moveTab(tab.id, this.windowId)
      await this.api.group(this.windowId, [tab.id]).catch(() => {})
      if (this.autoAttach) await this.attach(tab.id)
    } catch (error) {
      this.log(`new tab ${tab.id}: ${error.message}`)
    }
  }

  onTabRemoved(tabId) {
    this.forget(tabId)
  }

  /** The user dragged a tab to another window: it is theirs now. */
  onTabMoved(tabId, windowId) {
    if (windowId === this.windowId || !this.tabs.has(tabId)) return
    this.forget(tabId)
    void this.api.detach(tabId).catch(() => {})
  }

  /** Lets go of every tab (idle, disconnected): the window stays for the user. */
  async release() {
    const tabIds = [...this.tabs.keys()]
    for (const tabId of tabIds) this.forget(tabId)
    this.autoAttach = false
    await Promise.all(tabIds.map(tabId => this.api.detach(tabId).catch(() => {})))
  }
}
