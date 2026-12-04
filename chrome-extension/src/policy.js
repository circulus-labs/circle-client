// What Circle may ask of a tab over the debugger. The extension is the last line of defence: the
// agent side (browserd) only ever drives pages, so anything outside that is refused here, even if
// the link were taken over. See circle-docs/chrome-extension.md §5.2 and §6.

/** CDP domains a page session may use: what Playwright needs to drive and read a page. */
const PAGE_DOMAINS = new Set([
  'Accessibility',
  'CSS',
  'Console',
  'DOM',
  'DOMSnapshot',
  'Emulation',
  'Fetch',
  'IO',
  'Input',
  'Inspector',
  'Log',
  'Network',
  'Overlay',
  'Page',
  'Performance',
  'Runtime',
  'Security',
  'ServiceWorker',
  'Target',
])

/** Methods refused even in an allowed domain: cookies, other targets, the browser itself. */
const DENIED = new Set([
  'Network.getCookies',
  'Network.getAllCookies',
  'Network.setCookie',
  'Network.setCookies',
  'Network.deleteCookies',
  'Network.clearBrowserCookies',
  'Network.getResponseBodyForInterception',
  'Network.setCookieControls',
  'Page.getCookies',
  'Page.setDownloadBehavior',
  'Target.createTarget',
  'Target.closeTarget',
  'Target.attachToTarget',
  'Target.attachToBrowserTarget',
  'Target.createBrowserContext',
  'Target.disposeBrowserContext',
  'Target.getTargets',
  'Target.setDiscoverTargets',
  'Target.exposeDevToolsProtocol',
  'Target.setRemoteLocations',
])

/** Addresses a Circle tab may be sent to. */
export function allowedUrl(text) {
  if (text === 'about:blank') return true
  try {
    const url = new URL(String(text))
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/** Why a page-session command is refused, or undefined if it may go to the tab. */
export function refusal(method, params) {
  const domain = String(method).split('.')[0]
  if (!PAGE_DOMAINS.has(domain) || DENIED.has(method)) return `${method} is not allowed in Circle's Chrome link`
  if (method === 'Page.navigate' && !allowedUrl(params?.url)) return 'Circle only opens http and https pages in your Chrome'
  return undefined
}
