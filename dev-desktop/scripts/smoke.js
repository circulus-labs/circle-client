// Headless end-to-end check: drives a real circle-agent container through the same AgentClient
// and Transcript the desktop app uses, answers cards automatically, and prints the items.
//
//   node scripts/smoke.js ["prompt"]
//
// Reads CIRCLE_AGENT_TOKEN / HOST_PORT / CIRCLE_MODEL from ../../circle-agent/.env (or CIRCLE_ENV_FILE).

import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AgentClient } from '../src/agent-client.js'
import { readEnvFile } from '../src/env-file.js'
import { DEFAULT_MODEL_REF } from '../src/model-ref.js'
import { Transcript } from '../src/transcript.js'

const here = dirname(fileURLToPath(import.meta.url))
const env = { ...readEnvFile(resolve(process.env.CIRCLE_ENV_FILE ?? join(here, '../../../circle-agent/.env'))), ...process.env }
const sessionId = env.CIRCLE_SESSION ?? `smoke-${Date.now()}`
const prompt =
  process.argv[2] ??
  '先用 ask_user_question 让我在「明早 9 点」和「明早 10 点」之间选一个，然后用 bash 运行 `echo <我选的时间> > /workspace/smoke.txt && cat /workspace/smoke.txt`，最后一句话告诉我结果。'

const transcript = new Transcript()
const client = new AgentClient({
  url: env.CIRCLE_AGENT_URL ?? `ws://127.0.0.1:${env.HOST_PORT ?? 8787}/v1/dsh`,
  token: env.CIRCLE_AGENT_TOKEN ?? '',
  modelRef: env.CIRCLE_MODEL || DEFAULT_MODEL_REF,
  sessionId,
})

let sent = false
let ran = false
const finish = code => {
  for (const item of transcript.list()) {
    const detail =
      item.kind === 'tool'
        ? `${item.name} ${item.status}${item.isError ? ' (error)' : ''} → ${String(item.result ?? '').trim().slice(0, 80)}`
        : item.kind === 'question'
          ? `${item.status} ${JSON.stringify(item.answer ?? {})}`
          : item.kind === 'approval'
            ? `${item.toolName} ${item.status}`
            : String(item.text ?? '').slice(0, 160)
    console.log(`${item.kind.padEnd(9)} ${item.hidden ? '(hidden) ' : ''}${detail}`)
  }
  client.stop()
  process.exit(code)
}

client.on('status', async status => {
  if (status.connection === 'error' || status.connection === 'replaced') {
    console.error(`connection ${status.connection}: ${status.detail}`)
    finish(1)
  }
  if (status.connection === 'connected' && !sent) {
    sent = true
    console.log(`connected · ${status.route.provider} / ${status.route.model} · session ${sessionId}`)
    const result = await client.send(prompt)
    console.log(`queued ${JSON.stringify(result)}`)
    return // `status` is stale after the await
  }
  if (status.agent === 'running') ran = true
  if (ran && status.agent === 'idle') setTimeout(() => finish(0), 300)
})

client.on('frame', frame => {
  for (const item of transcript.applyFrame(frame, sessionId)) {
    if (item.status !== 'pending') continue
    if (item.kind === 'question') {
      const answers = item.questions.map(q => ({ id: q.id, selected: [q.options?.[0]?.label].filter(Boolean) }))
      client.respond(item.rpcId, { answers })
      transcript.upsert(item.key, { status: 'answered', answer: { answers } })
    } else if (item.kind === 'approval') {
      client.respond(item.rpcId, { outcome: 'allowed-once' })
      transcript.upsert(item.key, { status: 'answered', answer: { outcome: 'allowed-once' } })
    }
  }
})

setTimeout(() => {
  console.error('timed out')
  finish(1)
}, 180_000).unref()

client.start()
