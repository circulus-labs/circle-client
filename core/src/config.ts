// The one configuration document every client installation keeps (docs/connection-state.md §4).
// `binding === null` means "not set up yet": show the welcome screen.

export const CONFIG_KEY = 'config'
export const CREDENTIAL_KEY = 'device-credential'
export const CONFIG_SCHEMA_VERSION = 1

export interface Binding {
  kind: 'self-hosted' | 'cloud'
  /** e.g. http://127.0.0.1:8080 — no trailing slash. */
  baseUrl: string
  /** Identity of the gateway's data; a change means the server was reset. */
  serverId: string
  label: string
  device: { id: string; name: string }
  /** Cloud only. */
  account?: { id: string; displayName: string }
  /**
   * Paired end-to-end through a relay (plan B): `baseUrl` is the relay, and everything goes
   * through an encrypted channel to the agent's home server. The secret half is in the credential.
   */
  e2e?: { agentId: string; agentKey: string; fingerprint: string }
  /** ISO time. */
  boundAt: string
}

export interface ClientConfig {
  schemaVersion: number
  binding: Binding | null
  ui?: { theme?: 'system' | 'light' | 'dark' }
}

export interface DeviceCredential {
  /** The gateway's device credential. For an end-to-end binding a placeholder: the agent's endpoint authenticates the device by its key. */
  accessToken: string
  /** End-to-end bindings: this device's static secret key and its relay credential. */
  e2e?: { deviceSecret: string; relayToken: string }
}

export const emptyConfig = (): ClientConfig => ({ schemaVersion: CONFIG_SCHEMA_VERSION, binding: null })

/** Brings a stored config up to the current schema; unknown or broken documents reset to empty. */
export function migrateConfig(stored: unknown): ClientConfig {
  if (typeof stored !== 'object' || stored === null) return emptyConfig()
  const config = stored as Partial<ClientConfig>
  if (config.schemaVersion !== CONFIG_SCHEMA_VERSION) return emptyConfig() // first version: nothing to migrate from
  const binding = config.binding
  const valid =
    binding === null ||
    (typeof binding === 'object' &&
      binding !== undefined &&
      typeof binding.baseUrl === 'string' &&
      typeof binding.serverId === 'string' &&
      typeof binding.device?.id === 'string')
  if (!valid) return emptyConfig()
  return { schemaVersion: CONFIG_SCHEMA_VERSION, binding: binding ?? null, ...(config.ui ? { ui: config.ui } : {}) }
}

/** Normalizes what a user typed as the server address: adds http(s)://, drops trailing slashes. */
export function normalizeBaseUrl(input: string): string {
  let text = input.trim()
  if (!text) throw new Error('请输入服务器地址')
  if (!/^https?:\/\//i.test(text)) {
    const local = /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(text)
    text = `${local ? 'http' : 'https'}://${text}`
  }
  const url = new URL(text)
  url.hash = ''
  url.search = ''
  return url.toString().replace(/\/+$/, '')
}

/** True for plain http to something that is not this machine: worth a warning before pairing. */
export function isInsecureRemote(baseUrl: string): boolean {
  const url = new URL(baseUrl)
  if (url.protocol === 'https:') return false
  return !/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(url.hostname)
}
