// A Circle account on circle-server (circle-docs/hosted.md §5): register with an emailed code,
// sign in, keep the session fresh, sign out. Independent of the agent connection: the account
// says which agents you may reach, the device keys say whether an agent trusts you (hosted.md §2).
//
// Storage: the server address and the signed-in user in kv; the refresh token in the platform's
// secret store (the keychain); the access token only in memory.
import { normalizeBaseUrl } from './config.js'
import { Emitter, type Platform } from './platform.js'

export const ACCOUNT_KEY = 'account'
export const ACCOUNT_REFRESH_KEY = 'account-refresh-token'

export interface AccountUser {
  id: string
  email: string
}

export interface Account {
  /** circle-server's base URL, e.g. https://circle.example.com */
  server: string
  user: AccountUser
}

export interface AccountProfile extends AccountUser {
  createdAt: string
  agents: string[]
}

/** What this server asks for when registering. */
export interface AccountRules {
  inviteRequired: boolean
  emailVerifyRequired: boolean
}

/** A new agent under this account; `relayToken` is shown this once and only to the machine that runs it. */
export interface EnrolledAgent {
  agentId: string
  relayUrl: string
  relayPublicUrl: string
  relayToken: string
}

export type AccountEvents = { account: Account | null }

/** A refusal from circle-server: `code` is its error code (e.g. "invalid_credentials"), the message is for people. */
export class AccountError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message)
  }
}

interface TokenResponse {
  user: AccountUser
  access_token: string
  expires_in: number
  refresh_token: string
}

/** Refresh this long before the access token expires, so a request never carries a stale one. */
const EXPIRY_MARGIN_MS = 60_000

export class AccountClient extends Emitter<AccountEvents> {
  private current: Account | null = null
  private access: { token: string; expiresAt: number } | undefined
  /** The one refresh in flight. A refresh token works once: two at a time would sign this device out. */
  private refreshing: Promise<string> | undefined
  /** Between register and verify: where the code was sent. */
  private pending: { server: string; email: string } | undefined

  constructor(private readonly platform: Platform) {
    super()
  }

  async start(): Promise<void> {
    const saved = await this.platform.kv.get<Account>(ACCOUNT_KEY)
    const refresh = await this.platform.secrets.get(ACCOUNT_REFRESH_KEY)
    // Both halves or nothing: a half-written sign-in (or a keychain that was cleared) is no sign-in.
    this.current = saved && refresh ? saved : null
    if (!this.current && (saved || refresh)) await this.forget()
  }

  get account(): Account | null {
    return this.current
  }

  /** The server address to suggest: the last one used. */
  async lastServer(): Promise<string | undefined> {
    return (await this.platform.kv.get<{ server?: string }>('account-server'))?.server
  }

  /** What registering at `server` needs. Servers from before this endpoint need both. */
  async rules(server: string): Promise<AccountRules> {
    const body = await this.call<{ invite_required?: boolean; email_verify_required?: boolean }>(normalizeBaseUrl(server), 'GET', '/api/auth/config').catch(error => {
      if (error instanceof AccountError && error.status === 404) return undefined
      throw error
    })
    return { inviteRequired: body?.invite_required ?? true, emailVerifyRequired: body?.email_verify_required ?? true }
  }

  /**
   * Step 1 of registration. Either circle-server emails a 6-digit code (or says it did; see
   * hosted.md §5) and this returns null, or it does not verify addresses and the account is ready.
   */
  async register(server: string, email: string, password: string, invite?: string): Promise<Account | null> {
    const base = await this.checkServer(server)
    const body = await this.call<Partial<TokenResponse>>(base, 'POST', '/api/auth/register', { email: email.trim(), password, ...(invite?.trim() ? { invite: invite.trim() } : {}) })
    if (body.access_token) return this.signedIn(base, body as TokenResponse)
    this.pending = { server: base, email: email.trim() }
    return null
  }

  /** Step 2: the code from the email creates the account and signs in. */
  async verify(code: string, email?: string): Promise<Account> {
    if (!this.pending) throw new Error('先填写注册信息，获取验证码。')
    const { server } = this.pending
    const body = await this.call<TokenResponse>(server, 'POST', '/api/auth/verify', { email: email?.trim() || this.pending.email, code: code.trim() })
    this.pending = undefined
    return this.signedIn(server, body)
  }

  async login(server: string, email: string, password: string): Promise<Account> {
    const base = await this.checkServer(server)
    const body = await this.call<TokenResponse>(base, 'POST', '/api/auth/login', { email: email.trim(), password })
    return this.signedIn(base, body)
  }

  /** A valid access token, refreshing it when it is about to expire. Signs out if the session is gone. */
  async accessToken(): Promise<string> {
    if (!this.current) throw new AccountError(401, 'unauthorized', '还没有登录 Circle 账号。')
    if (this.access && this.access.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return this.access.token
    this.refreshing ??= this.refresh().finally(() => (this.refreshing = undefined))
    return this.refreshing
  }

  /** The account as the server sees it now; also confirms the session still works. */
  async profile(): Promise<AccountProfile> {
    const account = this.requireAccount()
    let token = await this.accessToken()
    try {
      return toProfile(await this.call(account.server, 'GET', '/api/me', undefined, token))
    } catch (error) {
      if (!(error instanceof AccountError) || error.status !== 401) throw error
      this.access = undefined // e.g. the server's signing key changed: try once with a fresh token
      token = await this.accessToken()
      return toProfile(await this.call(account.server, 'GET', '/api/me', undefined, token))
    }
  }

  /** Adds an agent to this account. The access token from here on names it, so pairing can follow at once. */
  async enrollAgent(name: string): Promise<EnrolledAgent> {
    const account = this.requireAccount()
    const body = await this.call<{ agent: { id: string }; relay_url: string; relay_public_url: string; relay_token: string; access_token: string; expires_in?: number }>(
      account.server, 'POST', '/api/agents', { name: name.trim().slice(0, 120) || 'Mac', kind: 'desktop' }, await this.accessToken(),
    )
    this.access = { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 900) * 1000 }
    return { agentId: body.agent.id, relayUrl: body.relay_url, relayPublicUrl: body.relay_public_url, relayToken: body.relay_token }
  }

  /** An access token made now, so it lists every agent the account has. */
  async freshAccessToken(): Promise<string> {
    this.access = undefined
    return this.accessToken()
  }

  /** Signs this device out. The server is told when it can be reached; locally it always happens. */
  async logout(): Promise<void> {
    const account = this.current
    const refresh = await this.platform.secrets.get(ACCOUNT_REFRESH_KEY)
    await this.forget()
    if (account && refresh) {
      await this.call(account.server, 'POST', '/api/auth/logout', { refresh_token: refresh }).catch(() => {})
    }
  }

  /** Signs every device of this account out, this one included. */
  async logoutAll(): Promise<void> {
    const account = this.requireAccount()
    const token = await this.accessToken()
    await this.call(account.server, 'POST', '/api/auth/logout-all', undefined, token)
    await this.forget()
  }

  // ---- internals ---------------------------------------------------------------------------------

  private requireAccount(): Account {
    if (!this.current) throw new AccountError(401, 'unauthorized', '还没有登录 Circle 账号。')
    return this.current
  }

  private async checkServer(server: string): Promise<string> {
    const base = normalizeBaseUrl(server)
    let health: { service?: string }
    try {
      health = await this.call(base, 'GET', '/api/healthz')
    } catch (error) {
      if (error instanceof AccountError && error.status === 0) throw error
      throw new Error(`${base} 不是 Circle 账号服务器。`)
    }
    if (health?.service !== 'circle-server') throw new Error(`${base} 不是 Circle 账号服务器。`)
    await this.platform.kv.set('account-server', { server: base })
    return base
  }

  private async refresh(): Promise<string> {
    const account = this.requireAccount()
    const refresh = await this.platform.secrets.get(ACCOUNT_REFRESH_KEY)
    if (!refresh) {
      await this.forget()
      throw new AccountError(401, 'invalid_refresh_token', '登录已失效，请重新登录。')
    }
    let body: TokenResponse
    try {
      body = await this.call<TokenResponse>(account.server, 'POST', '/api/auth/refresh', { refresh_token: refresh })
    } catch (error) {
      // 401: signed out elsewhere, expired, or the token was reused. Anything else (offline, 5xx): keep it for later.
      if (error instanceof AccountError && error.status === 401) await this.forget()
      throw error
    }
    await this.store(account.server, body)
    return body.access_token
  }

  private async signedIn(server: string, body: TokenResponse): Promise<Account> {
    await this.store(server, body)
    return this.current!
  }

  private async store(server: string, body: TokenResponse): Promise<void> {
    // The refresh token first: if the app dies in between, start() finds no account and asks to sign in again.
    await this.platform.secrets.set(ACCOUNT_REFRESH_KEY, body.refresh_token)
    const account: Account = { server, user: { id: body.user.id, email: body.user.email } }
    await this.platform.kv.set(ACCOUNT_KEY, account)
    this.access = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 }
    const changed = this.current?.user.id !== account.user.id || this.current?.server !== account.server
    this.current = account
    if (changed) this.emit('account', account)
  }

  private async forget(): Promise<void> {
    const had = this.current !== null
    this.current = null
    this.access = undefined
    await this.platform.secrets.delete(ACCOUNT_REFRESH_KEY)
    await this.platform.kv.delete(ACCOUNT_KEY)
    if (had) this.emit('account', null)
  }

  private async call<T>(base: string, method: string, path: string, body?: unknown, token?: string): Promise<T> {
    const doFetch = this.platform.fetch ?? globalThis.fetch
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (token) headers.Authorization = `Bearer ${token}`
    let res: Response
    try {
      res = await doFetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    } catch (error) {
      throw new AccountError(0, 'unreachable', `连不上账号服务器：${(error as Error).message}`)
    }
    if (res.status === 204) return undefined as T
    const parsed = await res.json().catch(() => undefined)
    if (res.ok) return parsed as T
    const retry = Number(res.headers.get('Retry-After') ?? '') || undefined
    if (parsed && typeof parsed.error === 'string' && typeof parsed.message === 'string') {
      throw new AccountError(res.status, parsed.error, parsed.message, retry)
    }
    if (res.status === 422) throw new AccountError(422, 'invalid_input', invalidInput(parsed))
    throw new AccountError(res.status, 'http_error', `账号服务器出错了（HTTP ${res.status}）。`)
  }
}

function toProfile(body: { id: string; email: string; created_at: string; agents: string[] }): AccountProfile {
  return { id: body.id, email: body.email, createdAt: body.created_at, agents: body.agents ?? [] }
}

/** FastAPI's 422 says which field was wrong; turn the common ones into a sentence. */
function invalidInput(body: { detail?: { loc?: unknown[] }[] } | undefined): string {
  const fields = new Set((body?.detail ?? []).map(d => String(d.loc?.[d.loc.length - 1] ?? '')))
  if (fields.has('email')) return '邮箱格式不对。'
  if (fields.has('code')) return '验证码是 6 位数字。'
  return '填写的内容格式不对。'
}
