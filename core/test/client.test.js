// CircleClient against a real circle-gateway (from the sibling repo) and its fake agent:
// pairing, chat, the offline outbox, catching up from the cache, cards, abort, revocation
// and a server reset. Needs `pnpm build` in ../../circle-gateway first.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import WebSocket from 'ws'
import { CircleClient, Timeline } from '../dist/index.js'
import { fakeAgent, startGateway, until } from '../../../circle-gateway/gateway/test/helpers.js'

/** In-memory platform; `shared` lets two client instances use the same "disk". */
function memoryPlatform(shared = { kv: new Map(), secrets: new Map(), cache: new Map() }) {
  const store = map => ({
    get: async key => (map.has(key) ? structuredClone(map.get(key)) : undefined),
    set: async (key, value) => void map.set(key, structuredClone(value)),
    delete: async key => void map.delete(key),
  })
  return {
    shared,
    kv: store(shared.kv),
    cache: store(shared.cache),
    secrets: store(shared.secrets),
    openSocket: (url, token) => new WebSocket(url, { headers: { authorization: `Bearer ${token}` } }),
    client: { name: 'test', version: '0.0.0', platform: 'test' },
  }
}

function watch(client) {
  const statuses = []
  const toasts = []
  client.on('status', s => statuses.push(s))
  client.on('toast', t => toasts.push(t))
  const phase = (predicate, timeoutMs) => until(() => predicate(client.status), timeoutMs)
  const item = (predicate, timeoutMs) => until(() => client.items().find(predicate), timeoutMs).then(() => client.items().find(predicate))
  return { statuses, toasts, phase, item }
}

const connected = s => s.phase === 'connected'
const idle = s => s.phase === 'connected' && s.agent.state === 'idle'

test('pairs, chats, and redraws from the cache without duplicates', async () => {
  const gw = await startGateway()
  const agent = await fakeAgent(gw)
  const platform = memoryPlatform()
  const client = new CircleClient(platform)
  const w = watch(client)
  try {
    await client.start()
    assert.equal(client.status.phase, 'setup')
    const probe = await client.probe(gw.http.replace('http://', ''))
    assert.equal(probe.insecure, false)

    const binding = await client.pair(gw.http, gw.store.createSetupCode(60_000), 'Test Mac')
    assert.equal(binding.device.name, 'Test Mac')
    await w.phase(idle)

    client.send('hello')
    const reply = await w.item(i => i.kind === 'assistant')
    assert.equal(reply.text, 'echo: hello')
    const tool = client.items().find(i => i.kind === 'tool')
    assert.deepEqual([tool.name, tool.status, tool.output], ['read', 'done', 'file a'])
    const mine = client.items().find(i => i.kind === 'user')
    assert.equal(mine.pending, undefined)
    client.stop()

    // A second start on the same "disk" redraws from cache and only catches up on new events.
    const again = new CircleClient(memoryPlatform(platform.shared))
    let firstReset
    again.on('reset', items => (firstReset ??= items.map(i => i.kind)))
    await again.start()
    assert.deepEqual(firstReset, ['user', 'tool', 'assistant'])
    await until(() => again.status.phase === 'connected')
    await new Promise(r => setTimeout(r, 100))
    assert.equal(again.items().length, 3)
    again.stop()
  } finally {
    client.stop()
    agent.close()
    await gw.stop()
  }
})

test('messages typed while the gateway is unreachable are sent after reconnecting', async () => {
  const gw = await startGateway()
  const platform = memoryPlatform()
  const client = new CircleClient(platform)
  const w = watch(client)
  let agent
  try {
    await client.start()
    await client.pair(gw.http, gw.store.createSetupCode(60_000), 'laptop')
    await w.phase(connected)
    // Gateway goes away; the client keeps retrying.
    await gw.stop({ keep: true })
    await w.phase(s => s.phase === 'reconnecting')
    client.send('while offline')
    assert.equal(client.items().at(-1).pending, true)

    const back = await startGateway({ dir: gw.dataDir })
    // Same data, new port: point the stored binding at it (a real restart keeps the port).
    platform.shared.kv.get('config').binding.baseUrl = back.http
    client.stop()
    const resumed = new CircleClient(memoryPlatform(platform.shared))
    const w2 = watch(resumed)
    await resumed.start()
    agent = await fakeAgent(back)
    const reply = await w2.item(i => i.kind === 'assistant', 8000)
    assert.equal(reply.text, 'echo: while offline')
    assert.equal(resumed.items().filter(i => i.kind === 'user').length, 1)
    assert.deepEqual(agent.state.queries, ['while offline'])
    resumed.stop()
    agent.close()
    await back.stop()
  } finally {
    client.stop()
  }
})

test('cards: answer from one device, closed on the other; abort ends the turn', async () => {
  const gw = await startGateway()
  const agent = await fakeAgent(gw)
  const a = new CircleClient(memoryPlatform())
  const b = new CircleClient(memoryPlatform())
  const wa = watch(a)
  const wb = watch(b)
  try {
    await a.start()
    await b.start()
    await a.pair(gw.http, gw.store.createSetupCode(60_000), 'phone')
    await b.pair(gw.http, gw.store.createSetupCode(60_000), 'laptop')
    await wa.phase(idle)
    await wb.phase(idle)

    a.send('ask')
    const cardA = await wa.item(i => i.kind === 'card' && i.status === 'open')
    await wb.item(i => i.kind === 'card' && i.status === 'open')
    b.answer(cardA.card.id, { action: 'answer', answers: [{ id: 'q', selected: ['16:00'] }] })
    await wa.item(i => i.kind === 'card' && i.status === 'answered')
    const reply = await wa.item(i => i.kind === 'assistant')
    assert.match(reply.text, /16:00/)

    // Answering a closed card is reported, not thrown.
    a.answer(cardA.card.id, { action: 'cancel' })
    await until(() => wa.toasts.length > 0)
    assert.match(wa.toasts[0].text, /已经回答过/)

    a.send('hang')
    await wa.phase(s => s.phase === 'connected' && s.agent.state === 'running')
    a.abort()
    await wb.item(i => i.kind === 'notice' && i.code === 'turn_aborted')
    await wa.phase(idle)
  } finally {
    a.stop()
    b.stop()
    agent.close()
    await gw.stop()
  }
})

test('a device revoked elsewhere goes back to setup', async () => {
  const gw = await startGateway()
  const phone = new CircleClient(memoryPlatform())
  const laptop = new CircleClient(memoryPlatform())
  const wp = watch(phone)
  try {
    await phone.start()
    await laptop.start()
    const p = await phone.pair(gw.http, gw.store.createSetupCode(60_000), 'phone')
    await laptop.pair(gw.http, gw.store.createSetupCode(60_000), 'laptop')
    await wp.phase(connected)
    const devices = await laptop.devices()
    assert.deepEqual(devices.map(d => d.name).sort(), ['laptop', 'phone'])
    await laptop.revoke(p.device.id)
    await wp.phase(s => s.phase === 'needs-attention' && s.reason === 'signed-out')
    assert.equal(phone.binding, null)

    // Signing out revokes this device on the server too.
    await laptop.signOut()
    assert.equal(laptop.binding, null)
    assert.equal(gw.store.deviceCount(), 0)
  } finally {
    phone.stop()
    laptop.stop()
    await gw.stop()
  }
})

test('a server reset clears the cached conversation', async () => {
  const gw = await startGateway()
  const agent = await fakeAgent(gw)
  const platform = memoryPlatform()
  const client = new CircleClient(platform)
  const w = watch(client)
  try {
    await client.start()
    await client.pair(gw.http, gw.store.createSetupCode(60_000), 'laptop')
    await w.phase(idle)
    client.send('hello')
    await w.item(i => i.kind === 'assistant')
    client.stop()
    // Pretend the cached data came from another server.
    platform.shared.kv.get('config').binding.serverId = 'srv_old'
    platform.shared.cache.set('history/srv_old', platform.shared.cache.get(`history/${gw.store.serverId()}`))
    const again = new CircleClient(memoryPlatform(platform.shared))
    const w2 = watch(again)
    await again.start()
    assert.equal(again.items().length, 3)
    await until(() => w2.toasts.length > 0).catch(error => {
      throw new Error(`${error.message}; statuses ${JSON.stringify(w2.statuses)}`)
    })
    assert.match(w2.toasts[0].text, /重置/)
    assert.equal(again.binding.serverId, gw.store.serverId())
    // Rebuilt from the server's recent history, not the stale cache.
    await until(() => again.items().length === 3 && again.status.phase === 'connected')
    again.stop()
  } finally {
    client.stop()
    agent.close()
    await gw.stop()
  }
})

test('timeline folds events idempotently and marks stale cards', () => {
  const t = new Timeline()
  t.addPending('c1', 'hi', 1)
  t.apply({ seq: 1, time: 2, kind: 'user_message', clientId: 'c1', text: 'hi', deviceId: 'd' })
  t.apply({ seq: 2, time: 3, kind: 'tool_start', toolCallId: 'x', name: 'bash', args: '{}' })
  t.apply({ seq: 3, time: 4, kind: 'card', card: { id: 'k', kind: 'approval', toolName: 'bash', createdAt: 4 } })
  assert.deepEqual(t.apply({ seq: 2, time: 3, kind: 'tool_start', toolCallId: 'x', name: 'bash', args: '{}' }), [])
  t.apply({ seq: 4, time: 5, kind: 'turn_end', outcome: 'aborted' })
  assert.equal(t.get('tool:x').status, 'stopped')
  assert.equal(t.get('user:c1').pending, undefined)
  assert.equal(t.syncOpenCards([]).length, 1)
  assert.equal(t.get('card:k').status, 'aborted')
  const copy = new Timeline(JSON.parse(JSON.stringify(t.snapshot())))
  assert.equal(copy.cursor, 4)
  assert.equal(copy.list().length, 4)
})

test('attachments: upload, send with a message, see them in the timeline and on another device', async () => {
  const gw = await startGateway()
  const agent = await fakeAgent(gw)
  const platform = memoryPlatform()
  const client = new CircleClient(platform)
  const w = watch(client)
  try {
    await client.start()
    await client.pair(gw.http, gw.store.createSetupCode(60_000), 'laptop')
    await w.phase(idle)

    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pixels')])
    const image = await client.uploadAttachment(new Blob([png], { type: 'image/png' }), '截图.png', 'image/png')
    const notes = await client.uploadAttachment(new TextEncoder().encode('meeting notes'), 'notes.txt', 'text/plain')
    assert.deepEqual([image.kind, notes.kind], ['image', 'file'])

    const id = client.send('', [image, notes])
    const pending = client.items().find(i => i.key === `user:${id}`)
    assert.deepEqual(pending.attachments.map(a => a.name), ['截图.png', 'notes.txt'])
    await w.item(i => i.kind === 'assistant')
    assert.equal(client.items().find(i => i.key === `user:${id}`).pending, undefined)
    assert.deepEqual(agent.state.blocks[0].map(b => b.type), ['image', 'text'])
    assert.equal(agent.state.saved[0].name, 'notes.txt')

    const { data, mimeType } = await client.attachmentData(image.id)
    assert.equal(mimeType, 'image/png')
    assert.deepEqual(Buffer.from(data), png)

    // Another device sees the attachments in history.
    const other = new CircleClient(memoryPlatform())
    await other.pair(gw.http, gw.store.createSetupCode(60_000), 'phone')
    await until(() => other.items().some(i => i.kind === 'user'))
    assert.deepEqual(other.items().find(i => i.kind === 'user').attachments.map(a => a.id), [image.id, notes.id])
    other.stop()

    assert.throws(() => client.send('   '), /empty message/)
  } finally {
    client.stop()
    agent.close()
    await gw.stop()
  }
})

test('reminders: features, the shared list on two devices, rollback, cache, and a due reminder in the timeline', async () => {
  const gw = await startGateway()
  const agent = await fakeAgent(gw)
  const mac = new CircleClient(memoryPlatform())
  const phonePlatform = memoryPlatform()
  const phone = new CircleClient(phonePlatform)
  const w = watch(mac)
  try {
    await mac.start()
    await mac.pair(gw.http, gw.store.createSetupCode(60_000), 'mac')
    await phone.start()
    await phone.pair(gw.http, gw.store.createSetupCode(60_000), 'phone')
    await until(() => mac.features().includes('reminders') && phone.features().includes('reminders'))

    // One device adds, the other sees it live.
    const milk = await mac.createReminder({ title: '买牛奶' })
    await until(() => phone.reminders().some(r => r.id === milk.id))

    // A change shows at once, before the server answers, and arrives on the other device.
    const pending = mac.updateReminder(milk.id, { completed: true, dueDate: '2026-11-25' })
    assert.equal(mac.reminders().find(r => r.id === milk.id).completed, true, 'applied locally right away')
    await pending
    await until(() => phone.reminders().find(r => r.id === milk.id)?.completed === true)
    assert.equal(phone.reminders().find(r => r.id === milk.id).dueDate, '2026-11-25')

    // A change the server refuses is rolled back.
    await assert.rejects(mac.updateReminder(milk.id, { dueDate: '2026-02-30' }), /dueDate/)
    assert.equal(mac.reminders().find(r => r.id === milk.id).dueDate, '2026-11-25')

    // The agent deletes it; both devices drop it.
    const res = await fetch(`${gw.agentHttp}/v1/agent/reminders/${milk.id}`, { method: 'DELETE', headers: { authorization: 'Bearer test-agent-credential' } })
    assert.equal(res.status, 200)
    await until(() => mac.reminders().length === 0 && phone.reminders().length === 0)

    // A timed one comes due: a reminder item, then the agent's reply.
    await phone.createReminder({ title: 'Call Mum', dueAt: Date.now() + 100 })
    const due = await w.item(i => i.kind === 'reminder')
    assert.equal(due.reminder.title, 'Call Mum')
    assert.match((await w.item(i => i.kind === 'assistant')).text, /circle-reminder/)

    // The list and the features come back from the cache on the next start, before connecting.
    phone.stop()
    const again = new CircleClient(memoryPlatform(phonePlatform.shared))
    let cachedFeatures
    again.on('features', f => (cachedFeatures ??= f))
    await again.start()
    assert.ok(cachedFeatures.includes('reminders'))
    assert.deepEqual(again.reminders().map(r => r.title), ['Call Mum'])
    again.stop()
  } finally {
    mac.stop()
    phone.stop()
    agent.close()
    await gw.stop()
  }
})

test('model settings: read, change from one device, the other hears it; keys come back as status only', async () => {
  const gw = await startGateway()
  const agent = await fakeAgent(gw, { settings: true })
  const mac = new CircleClient(memoryPlatform())
  const phone = new CircleClient(memoryPlatform())
  try {
    await mac.start()
    await mac.pair(gw.http, gw.store.createSetupCode(60_000), 'mac')
    await phone.start()
    await phone.pair(gw.http, gw.store.createSetupCode(60_000), 'phone')
    await until(() => mac.status.phase === 'connected' && mac.status.agent.state === 'idle' && phone.status.phase === 'connected')

    const before = await mac.settings()
    assert.equal(before.model, 'deepseek/deepseek-flash')
    const models = await mac.models()
    assert.ok(models.providers.find(p => p.id === 'openai').models.some(m => m.id === 'gpt-6-luna'))

    const heard = []
    phone.on('settings', s => heard.push(s))
    const after = await mac.updateSettings({ revision: before.revision, model: 'openai/gpt-6-luna', reasoning: 'low' })
    assert.equal(after.model, 'openai/gpt-6-luna')
    await until(() => heard.some(s => s.model === 'openai/gpt-6-luna'))
    await until(() => mac.status.phase === 'connected' && mac.status.agent.model === 'openai/gpt-6-luna' && mac.status.agent.state === 'idle')

    // A stale revision is refused with 409.
    await assert.rejects(phone.updateSettings({ revision: before.revision, model: 'deepseek/deepseek-flash' }), e => e.status === 409)

    const status = await mac.setCredential('OPENAI_API_KEY', 'sk-from-the-client-0123456789')
    assert.deepEqual(status, { configured: true, source: 'store', hint: '…6789' })
    assert.equal(agent.state.credentials.OPENAI_API_KEY, 'sk-from-the-client-0123456789')
    const read = await phone.settings()
    assert.equal(read.credentials.OPENAI_API_KEY.configured, true)
    assert.ok(!JSON.stringify(read).includes('sk-from-the-client'))
    assert.deepEqual(await mac.deleteCredential('OPENAI_API_KEY'), { configured: false })
  } finally {
    mac.stop()
    phone.stop()
    agent.close()
    await gw.stop()
  }
})

test('papers: the library the agent mirrors shows up, follows changes, opens PDFs and notes, and is cached', async () => {
  const gw = await startGateway()
  const agentAuth = { authorization: 'Bearer test-agent-credential' }
  const put = (path, body, type = 'application/json') =>
    fetch(`${gw.agentHttp}${path}`, { method: 'PUT', headers: { ...agentAuth, 'content-type': type }, body: type === 'application/json' ? JSON.stringify(body) : body })
  const platform = memoryPlatform()
  const mac = new CircleClient(platform)
  try {
    await mac.start()
    await mac.pair(gw.http, gw.store.createSetupCode(60_000), 'mac')
    await until(() => mac.features().includes('papers'))
    assert.deepEqual(mac.papers(), { papers: [], documents: [] })

    // The agent adds a paper and its PDF; the client refetches on papers_changed.
    assert.equal((await put('/v1/agent/papers/p1', { title: 'Attention Is All You Need', source: 'arXiv 1706.03762', pages: 15 })).status, 200)
    const pdf = Buffer.from('%PDF-1.4\nhello\n%%EOF\n')
    assert.equal((await put('/v1/agent/papers/p1/pdf', pdf, 'application/pdf')).status, 200)
    await until(() => mac.papers().papers[0]?.size === pdf.length)
    assert.deepEqual(Buffer.from(await mac.paperPdf('p1')), pdf)
    await assert.rejects(mac.paperPdf('p9'), /不在服务器上/)

    // A note.
    await put(`/v1/agent/papers/documents/note/${encodeURIComponent('精读.md')}`, { title: '精读', content: '# 精读\n\n[p.5]\n' })
    await until(() => mac.papers().documents.length === 1)
    assert.equal((await mac.paperDocument('note', '精读.md')).content, '# 精读\n\n[p.5]\n')

    // Back from the cache on the next start, before connecting.
    mac.stop()
    const again = new CircleClient(memoryPlatform(platform.shared))
    let cached
    again.on('papers', p => (cached ??= p))
    await again.start()
    assert.deepEqual(cached.papers.map(p => p.id), ['p1'])
    assert.deepEqual(cached.documents.map(d => d.name), ['精读.md'])
    again.stop()
  } finally {
    mac.stop()
    await gw.stop()
  }
})

test('动态: items the agent posts show up, follow changes, like / hide / refresh / pictures, and are cached', async () => {
  const gw = await startGateway()
  const agent = (method, path, body, type = 'application/json') =>
    fetch(`${gw.agentHttp}${path}`, {
      method,
      headers: { authorization: 'Bearer test-agent-credential', 'content-type': type },
      body: type === 'application/json' ? JSON.stringify(body) : body,
    }).then(r => r.json())
  const platform = memoryPlatform()
  const mac = new CircleClient(platform)
  try {
    await mac.start()
    await mac.pair(gw.http, gw.store.createSetupCode(60_000), 'mac')
    await until(() => mac.features().includes('feeds'))
    assert.deepEqual(mac.feeds(), { items: [], more: false, state: { refreshing: false } })

    const posted = await agent('POST', '/v1/agent/feeds', {
      items: [
        { title: 'Transformer 预测比特币', summary: '新论文。', url: 'https://news.example/a', topic: '加密货币预测', reason: '和你的作业相关' },
        { kind: 'note', title: 'SC6117 12 月 9 日截止', summary: '还有五天。' },
      ],
    })
    await until(() => mac.feeds().items.length === 2)
    const [news, note] = posted.items
    assert.deepEqual(mac.feeds().items.map(i => i.id), [news.id, note.id])

    // A picture, fetched once.
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 3]), Buffer.alloc(8)])
    await agent('PUT', `/v1/agent/feeds/${news.id}/image`, png, 'application/octet-stream')
    await until(() => mac.feeds().items[0].image?.width === 4)
    const image = await mac.feedImage(news.id)
    assert.equal(image.mimeType, 'image/png')
    assert.deepEqual(Buffer.from(image.data), png)
    assert.equal(mac.feedImage(news.id), mac.feedImage(news.id))

    // Like shows at once; hide takes it off the list.
    const liking = mac.patchFeedItem(news.id, { liked: true })
    assert.equal(mac.feeds().items[0].liked, true)
    await liking
    await mac.patchFeedItem(note.id, { hidden: true })
    assert.deepEqual(mac.feeds().items.map(i => i.id), [news.id])
    await assert.rejects(mac.patchFeedItem('feed_nope', { liked: true }))
    assert.deepEqual(mac.feeds().items.map(i => i.id), [news.id], 'a refused change is rolled back')

    // Refresh: the request is the server's state, and the agent's report follows.
    await mac.refreshFeeds()
    assert.ok(mac.feeds().state.refreshRequestedAt)
    await agent('PUT', '/v1/agent/feeds/state', { refreshing: true })
    await until(() => mac.feeds().state.refreshing)
    await agent('PUT', '/v1/agent/feeds/state', { refreshing: false, lastRefreshAt: Date.now(), lastError: { code: 'no_profile', message: '还不知道你关注什么' } })
    await until(() => mac.feeds().state.lastError?.code === 'no_profile')

    // Back from the cache on the next start, never as refreshing.
    await agent('PUT', '/v1/agent/feeds/state', { refreshing: true })
    await until(() => mac.feeds().state.refreshing)
    mac.stop()
    const again = new CircleClient(memoryPlatform(platform.shared))
    let cached
    again.on('feeds', f => (cached ??= f))
    await again.start()
    assert.deepEqual(cached.items.map(i => [i.id, i.liked]), [[news.id, true]])
    assert.equal(cached.state.refreshing, false)
    again.stop()
  } finally {
    mac.stop()
    await gw.stop()
  }
})

test('tasks: run now, repeats patched locally, and the background subagent in the timeline', async () => {
  const gw = await startGateway()
  const agent = await fakeAgent(gw)
  const mac = new CircleClient(memoryPlatform())
  const w = watch(mac)
  try {
    await mac.start()
    await mac.pair(gw.http, gw.store.createSetupCode(60_000), 'mac')
    await w.phase(idle)
    await until(() => mac.features().includes('tasks'))

    const task = await mac.createReminder({ title: '天气', task: '查明天新加坡的天气', dueAt: Date.now() + 86_400_000, repeat: 'daily' })
    assert.equal(task.repeat, 'daily')
    // Moving to a day drops the repeat at once, as the server will.
    const moving = mac.updateReminder(task.id, { dueDate: '2026-12-24' })
    assert.equal(mac.reminders().find(r => r.id === task.id).repeat, undefined)
    await moving
    await mac.updateReminder(task.id, { dueAt: Date.now() + 86_400_000, repeat: 'weekly', task: null })
    assert.deepEqual([mac.reminders().find(r => r.id === task.id).repeat, mac.reminders().find(r => r.id === task.id).task], ['weekly', undefined])
    await mac.updateReminder(task.id, { task: '查明天新加坡的天气', repeat: null })

    // 立即开始: the task runs now; the subagent shows as one item, running then done.
    const ran = await mac.runReminder(task.id)
    assert.equal(ran.completed, true)
    const running = await w.item(i => i.kind === 'subagent')
    assert.equal(running.description, 'Look up the weather')
    const done = await w.item(i => i.kind === 'subagent' && i.status === 'completed')
    assert.equal(done.summary, 'Sunny, 31°C.')
    assert.ok(done.endedAt >= done.time)
    assert.equal(mac.items().filter(i => i.kind === 'subagent').length, 1)
    await w.item(i => i.kind === 'assistant' && /forecast/.test(i.text))
  } finally {
    mac.stop()
    agent.close()
    await gw.stop()
  }
})

test('timeline: a subagent is one item from start to finish, and survives a turn ending', () => {
  const t = new Timeline()
  t.apply({ seq: 1, time: 10, kind: 'subagent_started', id: 'child-1', description: 'Read the papers' })
  t.apply({ seq: 2, time: 11, kind: 'turn_end', outcome: 'completed' })
  assert.equal(t.get('subagent:child-1').status, 'running')
  t.apply({ seq: 3, time: 50, kind: 'subagent_finished', id: 'child-1', outcome: 'error', summary: 'boom' })
  assert.deepEqual(
    (({ status, summary, endedAt, description }) => ({ status, summary, endedAt, description }))(t.get('subagent:child-1')),
    { status: 'error', summary: 'boom', endedAt: 50, description: 'Read the papers' },
  )
  // A finish without its start (it began before the cached history) still shows.
  t.apply({ seq: 4, time: 60, kind: 'subagent_finished', id: 'child-2', description: 'Look up flights', outcome: 'completed' })
  assert.equal(t.get('subagent:child-2').description, 'Look up flights')
  assert.equal(t.list().filter(i => i.kind === 'subagent').length, 2)
})

test('timeline: compaction and recap events become their own items', () => {
  const t = new Timeline()
  const [c] = t.apply({ seq: 1, time: 10, kind: 'compacted', trigger: 'idle', items: 40, tokens: 52000 })
  assert.deepEqual(c, { key: 'e:1', kind: 'compacted', time: 10, trigger: 'idle', items: 40, tokens: 52000 })
  const [r] = t.apply({ seq: 2, time: 11, kind: 'recap', title: '昨晚', text: '- a', sources: ['GitHub'] })
  assert.equal(r.kind, 'recap')
  assert.equal(r.title, '昨晚')
  assert.deepEqual(r.sources, ['GitHub'])
  assert.equal(t.list().length, 2)
})

test("a turn's usage lands on its last reply, not on an earlier turn's", () => {
  const t = new Timeline()
  const usage = { calls: 3, input: 30_000, cached: 27_000, output: 900, context: 12_000 }
  t.apply({ seq: 1, time: 1, kind: 'assistant_message', text: 'earlier turn' })
  t.apply({ seq: 2, time: 2, kind: 'user_message', clientId: 'c', text: 'go', deviceId: 'd' })
  t.apply({ seq: 3, time: 3, kind: 'assistant_message', text: 'first part' })
  t.apply({ seq: 4, time: 4, kind: 'tool_start', toolCallId: 'x', name: 'bash', args: '{}' })
  t.apply({ seq: 5, time: 5, kind: 'assistant_message', text: 'done' })
  const changed = t.apply({ seq: 6, time: 6, kind: 'turn_end', outcome: 'completed', usage })
  assert.deepEqual(changed.map(i => i.key), ['e:5'])
  assert.deepEqual(t.get('e:5').usage, usage)
  assert.equal(t.get('e:3').usage, undefined)
  // A turn that wrote nothing after the user's message: no reply to carry it.
  t.apply({ seq: 7, time: 7, kind: 'user_message', clientId: 'c2', text: 'again', deviceId: 'd' })
  assert.deepEqual(t.apply({ seq: 8, time: 8, kind: 'turn_end', outcome: 'completed', usage }), [])
  assert.equal(t.get('e:1').usage, undefined)
})
