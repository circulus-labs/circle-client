// CircleClient paired end-to-end (plan B): a real relay and agent endpoint from circle-gateway,
// the home server with its fake agent behind them. Needs `pnpm build` in ../../circle-gateway.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CircleClient } from '../dist/index.js'
import { Endpoint } from '../../../circle-gateway/gateway/dist/endpoint.js'
import { Relay } from '../../../circle-gateway/gateway/dist/relay.js'
import { fakeAgent, startGateway, until } from '../../../circle-gateway/gateway/test/helpers.js'

function memoryPlatform() {
  const shared = { kv: new Map(), secrets: new Map(), cache: new Map() }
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
    // Must never be used for an end-to-end binding.
    openSocket: () => {
      throw new Error('plain socket used')
    },
    fetch: () => Promise.reject(new Error('plain fetch used')),
    client: { name: 'test', version: '0.0.0', platform: 'test' },
  }
}

async function stack() {
  const relay = new Relay({ database: ':memory:', host: '127.0.0.1', port: 0, agentTokens: ['relay-cred'], version: 'test', keepaliveMs: 0 })
  const relayUrl = await relay.start()
  const gw = await startGateway()
  const agent = await fakeAgent(gw)
  const dir = mkdtempSync(join(tmpdir(), 'circle-core-e2e-'))
  const endpoint = new Endpoint({
    relayUrl: relayUrl.replace('http', 'ws') + '/v2/agent',
    relayToken: 'relay-cred',
    publicUrl: relayUrl,
    dir,
    home: { url: gw.http, createSetupCode: () => gw.store.createSetupCode(60_000), deviceActive: t => gw.store.authenticateDevice(t) !== undefined },
  })
  endpoint.start()
  await until(() => endpoint.agentId !== undefined)
  return {
    relay,
    gw,
    agent,
    endpoint,
    async stop() {
      await endpoint.stop()
      agent.ws.close()
      await gw.stop()
      await relay.stop()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

const idle = s => s.phase === 'connected' && s.agent.state === 'idle'

test('pairs with a pairing code, chats, uses the HTTP API and comes back after a restart, all end to end', async () => {
  const s = await stack()
  const platform = memoryPlatform()
  const client = new CircleClient(platform)
  try {
    await client.start()
    const { code, fingerprint } = s.endpoint.createPairing()
    assert.equal(client.inspectPairingCode(code).fingerprint, fingerprint)

    const binding = await client.pairE2E(code, 'Test Mac')
    assert.equal(binding.e2e.fingerprint, fingerprint)
    assert.match(binding.label, /端到端加密/)
    // The secret half is in the keychain, not in the config.
    assert.equal(JSON.stringify(platform.shared.kv.get('config')).includes(JSON.parse(platform.shared.secrets.get('device-credential')).e2e.deviceSecret), false)

    await until(() => idle(client.status))
    client.send('hello end to end')
    await until(() => client.items().some(i => i.kind === 'assistant' && i.text === 'echo: hello end to end'))

    // HTTP over the channel: devices, reminders, an attachment round trip.
    assert.ok((await client.devices()).some(d => d.id === binding.device.id && d.name === 'Test Mac'))
    const reminder = await client.createReminder({ title: 'e2e reminder' })
    assert.equal(reminder.title, 'e2e reminder')
    const bytes = new TextEncoder().encode('attachment bytes')
    const uploaded = await client.uploadAttachment(bytes, 'a.txt', 'text/plain')
    const back = await client.attachmentData(uploaded.id)
    assert.equal(new TextDecoder().decode(back.data), 'attachment bytes')

    // A fresh instance on the same "disk" reconnects with the stored binding.
    client.stop()
    const again = new CircleClient(platform)
    await again.start()
    await until(() => idle(again.status))
    again.send('after restart')
    await until(() => again.items().some(i => i.kind === 'assistant' && i.text === 'echo: after restart'))
    again.stop()
  } finally {
    client.stop()
    await s.stop()
  }
})

test('reconnects when the agent comes back, and signs out when the device is removed elsewhere', async () => {
  const s = await stack()
  const phone = new CircleClient(memoryPlatform())
  const laptop = new CircleClient(memoryPlatform())
  try {
    await phone.start()
    await laptop.start()
    await phone.pairE2E(s.endpoint.createPairing().code, 'phone')
    const l = await laptop.pairE2E(s.endpoint.createPairing().code, 'laptop')
    await until(() => idle(phone.status) && idle(laptop.status))

    await s.endpoint.stop()
    await until(() => phone.status.phase === 'reconnecting')
    s.endpoint.start()
    phone.reconnectNow()
    await until(() => idle(phone.status), 15_000)

    await phone.revoke(l.device.id)
    await until(() => laptop.status.phase === 'needs-attention' || laptop.status.phase === 'setup', 15_000)
    assert.equal(laptop.binding, null)
  } finally {
    phone.stop()
    laptop.stop()
    await s.stop()
  }
})

test('a wrong pairing code fails with a readable message', async () => {
  const s = await stack()
  const client = new CircleClient(memoryPlatform())
  try {
    await client.start()
    const code = s.endpoint.createPairing().code.replace(/s=[^&]+/, 's=AAAAAAAAAAAAAAAAAAAAAA')
    await assert.rejects(client.pairE2E(code, 'x'), /配对码不对/)
    assert.equal(client.binding, null)
  } finally {
    client.stop()
    await s.stop()
  }
})
