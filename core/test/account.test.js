// AccountClient against an in-memory stand-in for circle-server that follows its rules
// (circle-server README): emailed codes, rotating refresh tokens, reuse revokes the sign-in.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ACCOUNT_KEY, ACCOUNT_REFRESH_KEY, AccountClient, AccountError } from '../dist/index.js'

// Made-up values for tests only.
const PASSWORD = 'tangerine-orbit-42'
const INVITE = 'TEST-INVI-TE00'
const SERVER = 'http://127.0.0.1:8000'

function fakeServer({ accessTtl = 900 } = {}) {
  const users = new Map() // email -> { id, email, password }
  const pending = new Map() // email -> { password, code }
  const refresh = new Map() // token -> { userId, family, used, revoked }
  const access = new Map() // token -> userId
  const calls = []
  let n = 0
  const mailbox = []
  const reply = (status, body, headers = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
  const err = (status, error, message) => reply(status, { error, message })
  const issue = (user, family = `f${++n}`) => {
    const rt = `crf_${++n}`
    const at = `at_${++n}`
    refresh.set(rt, { userId: user.id, family, used: false, revoked: false })
    access.set(at, user.id)
    return { user: { id: user.id, email: user.email }, access_token: at, token_type: 'Bearer', expires_in: accessTtl, refresh_token: rt, refresh_expires_in: 2592000 }
  }
  const bearer = init => access.get(String(init.headers?.Authorization ?? '').replace(/^Bearer /, ''))

  async function fetch(url, init = {}) {
    const { pathname } = new URL(url)
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push(pathname)
    await new Promise(r => setTimeout(r, 5)) // let concurrent callers overlap
    switch (`${init.method ?? 'GET'} ${pathname}`) {
      case 'GET /api/healthz':
        return reply(200, { ok: true, service: 'circle-server', version: '0.1.0' })
      case 'POST /api/auth/register': {
        if (body.invite !== INVITE) return err(400, 'invalid_invite', '邀请码无效、已过期或已经用完。')
        const email = body.email.toLowerCase()
        if (!users.has(email)) {
          const code = String(100000 + ++n)
          pending.set(email, { password: body.password, code })
          mailbox.push({ email, code })
        }
        return reply(202, { status: 'code_sent', message: 'sent' })
      }
      case 'POST /api/auth/verify': {
        const email = body.email.toLowerCase()
        const p = pending.get(email)
        if (!p || p.code !== body.code) return err(400, 'invalid_code', '验证码不对或已失效，请重新获取。')
        pending.delete(email)
        const user = { id: `usr_${++n}`, email, password: p.password }
        users.set(email, user)
        return reply(201, issue(user))
      }
      case 'POST /api/auth/login': {
        const user = users.get(body.email.toLowerCase())
        if (!user || user.password !== body.password) return err(401, 'invalid_credentials', '邮箱或密码不对。')
        return reply(200, issue(user))
      }
      case 'POST /api/auth/refresh': {
        const t = refresh.get(body.refresh_token)
        if (!t) return err(401, 'invalid_refresh_token', '登录已失效，请重新登录。')
        if (t.used) {
          for (const other of refresh.values()) if (other.family === t.family) other.revoked = true
          return err(401, 'refresh_token_reused', '这个登录凭证被重复使用了，为了安全已经退出，请重新登录。')
        }
        if (t.revoked) return err(401, 'invalid_refresh_token', '登录已失效，请重新登录。')
        t.used = t.revoked = true
        const user = [...users.values()].find(u => u.id === t.userId)
        return reply(200, issue(user, t.family))
      }
      case 'POST /api/auth/logout': {
        const t = refresh.get(body.refresh_token)
        if (t) for (const other of refresh.values()) if (other.family === t.family) other.revoked = true
        return new Response(null, { status: 204 })
      }
      case 'POST /api/auth/logout-all': {
        const userId = bearer(init)
        if (!userId) return err(401, 'unauthorized', '没有登录或登录已过期。')
        for (const t of refresh.values()) if (t.userId === userId) t.revoked = true
        return new Response(null, { status: 204 })
      }
      case 'GET /api/me': {
        const userId = bearer(init)
        if (!userId) return err(401, 'unauthorized', '没有登录或登录已过期。')
        const user = [...users.values()].find(u => u.id === userId)
        return reply(200, { id: user.id, email: user.email, created_at: '2026-12-01T09:00:00+00:00', agents: [] })
      }
      default:
        return reply(404, { detail: 'Not Found' })
    }
  }
  return { fetch, mailbox, calls, refresh, access }
}

function memoryPlatform(fetch, shared = { kv: new Map(), secrets: new Map() }) {
  const store = map => ({
    get: async key => (map.has(key) ? structuredClone(map.get(key)) : undefined),
    set: async (key, value) => void map.set(key, structuredClone(value)),
    delete: async key => void map.delete(key),
  })
  return { shared, kv: store(shared.kv), cache: store(new Map()), secrets: store(shared.secrets), fetch, openSocket: () => null, client: { name: 'test', version: '0', platform: 'test' } }
}

async function registered(server, platform) {
  const client = new AccountClient(platform)
  await client.start()
  await client.register(SERVER, 'Ada@Example.com', PASSWORD, INVITE)
  const { code } = server.mailbox.at(-1)
  await client.verify(code)
  return client
}

test('registers with an emailed code and keeps the refresh token in the secret store', async () => {
  const server = fakeServer()
  const platform = memoryPlatform(server.fetch)
  const client = new AccountClient(platform)
  const events = []
  client.on('account', a => events.push(a))
  await client.start()
  assert.equal(client.account, null)

  await client.register('127.0.0.1:8000', 'Ada@Example.com', PASSWORD, INVITE)
  const account = await client.verify(server.mailbox.at(-1).code)
  assert.equal(account.server, SERVER)
  assert.equal(account.user.email, 'ada@example.com')
  assert.deepEqual(events, [account])

  // The refresh token sits in the keychain, never in the plain kv store.
  assert.match(platform.shared.secrets.get(ACCOUNT_REFRESH_KEY), /^crf_/)
  assert.ok(!JSON.stringify([...platform.shared.kv]).includes('crf_'))
  assert.deepEqual(platform.shared.kv.get(ACCOUNT_KEY), account)
  assert.equal(await client.lastServer(), SERVER)

  const profile = await client.profile()
  assert.equal(profile.email, 'ada@example.com')
  assert.deepEqual(profile.agents, [])
})

test("the server's refusals come through with their message", async () => {
  const server = fakeServer()
  const client = new AccountClient(memoryPlatform(server.fetch))
  await client.start()
  await assert.rejects(client.register(SERVER, 'ada@example.com', PASSWORD, 'WRONG'), e => e instanceof AccountError && e.code === 'invalid_invite' && /邀请码/.test(e.message))
  await assert.rejects(client.verify('123456'), /先填写注册信息/)
  await client.register(SERVER, 'ada@example.com', PASSWORD, INVITE)
  await assert.rejects(client.verify('000000'), e => e.code === 'invalid_code')
  await assert.rejects(client.login(SERVER, 'nobody@example.com', PASSWORD), e => e.status === 401 && e.message === '邮箱或密码不对。')
  assert.equal(client.account, null)
})

test('refuses an address that is not circle-server, and says so when nothing answers', async () => {
  const notServer = async () => new Response(JSON.stringify({ service: 'circle-gateway' }), { status: 200 })
  const client = new AccountClient(memoryPlatform(notServer))
  await client.start()
  await assert.rejects(client.login(SERVER, 'ada@example.com', PASSWORD), /不是 Circle 账号服务器/)

  const offline = async () => {
    throw new TypeError('fetch failed')
  }
  const lonely = new AccountClient(memoryPlatform(offline))
  await lonely.start()
  await assert.rejects(lonely.login(SERVER, 'ada@example.com', PASSWORD), e => e.code === 'unreachable' && /连不上账号服务器/.test(e.message))
})

test('a new app start finds the sign-in, and refreshes once even when asked many times at once', async () => {
  const server = fakeServer({ accessTtl: 0 }) // every access token is already stale
  const platform = memoryPlatform(server.fetch)
  await registered(server, platform)

  const again = new AccountClient(memoryPlatform(server.fetch, platform.shared))
  await again.start()
  assert.equal(again.account.user.email, 'ada@example.com')

  server.calls.length = 0
  const tokens = await Promise.all([again.accessToken(), again.accessToken(), again.accessToken()])
  assert.equal(new Set(tokens).size, 1)
  assert.deepEqual(server.calls, ['/api/auth/refresh']) // one refresh, not three (which would trip reuse detection)
  assert.ok(again.account) // still signed in
})

test('a fresh access token is reused until it nears expiry', async () => {
  const server = fakeServer({ accessTtl: 900 })
  const client = await registered(server, memoryPlatform(server.fetch))
  server.calls.length = 0
  await client.accessToken()
  await client.profile()
  assert.deepEqual(server.calls, ['/api/me'])
})

test('a session ended elsewhere signs this device out', async () => {
  const server = fakeServer({ accessTtl: 0 })
  const platform = memoryPlatform(server.fetch)
  const client = await registered(server, platform)
  const events = []
  client.on('account', a => events.push(a))

  for (const t of server.refresh.values()) t.revoked = true // e.g. "sign out everywhere" on another device
  await assert.rejects(client.accessToken(), e => e.code === 'invalid_refresh_token')
  assert.equal(client.account, null)
  assert.deepEqual(events, [null])
  assert.equal(platform.shared.secrets.has(ACCOUNT_REFRESH_KEY), false)
  assert.equal(platform.shared.kv.has(ACCOUNT_KEY), false)
})

test('a network failure during refresh keeps the sign-in for later', async () => {
  const server = fakeServer({ accessTtl: 0 })
  let offline = false
  const flaky = async (url, init) => {
    if (offline) throw new TypeError('fetch failed')
    return server.fetch(url, init)
  }
  const client = await registered(server, memoryPlatform(flaky))
  offline = true
  await assert.rejects(client.accessToken(), e => e.code === 'unreachable')
  assert.ok(client.account)
  offline = false
  assert.match(await client.accessToken(), /^at_/)
})

test('logout forgets the sign-in and tells the server; logout-all ends every device', async () => {
  const server = fakeServer()
  const laptop = await registered(server, memoryPlatform(server.fetch))
  const refreshToken = [...server.refresh.keys()].at(-1)
  await laptop.logout()
  assert.equal(laptop.account, null)
  assert.equal(server.refresh.get(refreshToken).revoked, true)
  await laptop.logout() // twice is fine

  // Access tokens here are stale at once, so the other device has to refresh on its next call.
  const short = fakeServer({ accessTtl: 0 })
  await registered(short, memoryPlatform(short.fetch))
  const a = new AccountClient(memoryPlatform(short.fetch))
  const b = new AccountClient(memoryPlatform(short.fetch))
  await a.start()
  await b.start()
  await a.login(SERVER, 'ada@example.com', PASSWORD)
  await b.login(SERVER, 'ADA@example.com', PASSWORD)
  await a.logoutAll()
  assert.equal(a.account, null)
  for (const t of short.refresh.values()) assert.equal(t.revoked, true)
  await assert.rejects(b.accessToken(), e => e.code === 'invalid_refresh_token')
  assert.equal(b.account, null)
})

test('a half-written sign-in is not a sign-in', async () => {
  const server = fakeServer()
  const platform = memoryPlatform(server.fetch)
  platform.shared.kv.set(ACCOUNT_KEY, { server: SERVER, user: { id: 'usr_1', email: 'ada@example.com' } })
  const client = new AccountClient(platform)
  await client.start()
  assert.equal(client.account, null)
  assert.equal(platform.shared.kv.has(ACCOUNT_KEY), false)
})

test('a server that does not verify addresses signs in at once; enrolling an agent replaces the access token', async () => {
  const seen = []
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname
    seen.push([path, init.headers?.Authorization])
    if (path === '/api/healthz') return reply(200, { service: 'circle-server' })
    if (path === '/api/auth/config') return reply(200, { invite_required: true, email_verify_required: false })
    if (path === '/api/auth/register') return reply(201, { user: { id: 'usr_1', email: 'ada@example.com' }, access_token: 'at_1', expires_in: 900, refresh_token: 'crf_1' })
    if (path === '/api/agents') return reply(201, { agent: { id: 'ag_1' }, relay_url: 'wss://r/v2/agent', relay_public_url: 'https://r', relay_token: 'crt_1', access_token: 'at_2', expires_in: 900 })
    return reply(404, { error: 'not_found', message: 'x' })
  }
  const client = new AccountClient(memoryPlatform(fetch))
  await client.start()
  assert.deepEqual(await client.rules(SERVER), { inviteRequired: true, emailVerifyRequired: false })
  assert.equal((await client.register(SERVER, 'ada@example.com', PASSWORD, 'X')).user.id, 'usr_1')
  assert.deepEqual(await client.enrollAgent('Mac'), { agentId: 'ag_1', relayUrl: 'wss://r/v2/agent', relayPublicUrl: 'https://r', relayToken: 'crt_1' })
  assert.equal(seen.at(-1)[1], 'Bearer at_1')
  assert.equal(await client.accessToken(), 'at_2')
})
