import assert from 'node:assert/strict'
import test from 'node:test'
import { parseModelRef } from '../src/model-ref.js'
import { Transcript } from '../src/transcript.js'

const event = (type, data, extra = {}) => ({
  jsonrpc: '2.0',
  method: 'session.event',
  params: { sessionId: 'main', event: { type, seq: extra.seq ?? 1, time: 1000, data } },
})

test('user and assistant messages become items; runtime context messages do not', () => {
  const t = new Transcript()
  t.applyFrame(event('user/message', { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }), 'main')
  t.applyFrame(event('user/message', { id: 'ctx', role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'time' }] }), 'main')
  t.applyFrame(
    event('assistant/message', {
      message: { id: 'a1', content: [{ type: 'reasoning', text: ' think ' }, { type: 'text', text: 'hello' }, { type: 'tool-call', id: 'c' }] },
    }),
    'main',
  )
  t.applyFrame(event('assistant/message', { message: { id: 'a2', content: [{ type: 'reasoning', text: '' }, { type: 'tool-call', id: 'c' }] } }), 'main')
  assert.deepEqual(
    t.list().map(({ key, kind, text, reasoning }) => ({ key, kind, text, reasoning })),
    [
      { key: 'msg:u1', kind: 'user', text: 'hi', reasoning: undefined },
      { key: 'msg:a1', kind: 'assistant', text: 'hello', reasoning: 'think' },
    ],
  )
})

test('events of other sessions are ignored', () => {
  const t = new Transcript()
  const frame = event('user/message', { id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: 'x' }] })
  assert.deepEqual(t.applyFrame(frame, 'other'), [])
})

test('a tool result merges into its call; ask_user_question calls stay hidden', () => {
  const t = new Transcript()
  t.applyFrame(event('tool/call', { callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' }), 'main')
  t.applyFrame(event('tool/call', { callId: 'c2', name: 'ask_user_question', arguments: '{}' }), 'main')
  t.applyFrame(
    event('tool/result', { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'a\nb' }] } }),
    'main',
  )
  const [bash, ask] = t.list()
  assert.equal(bash.status, 'done')
  assert.equal(bash.result, 'a\nb')
  assert.deepEqual(bash.args, { command: 'ls' })
  assert.equal(ask.hidden, true)
})

test('turn errors are shown and leftover running tools stop', () => {
  const t = new Transcript()
  t.applyFrame(event('tool/call', { callId: 'c1', name: 'bash', arguments: '{}' }), 'main')
  const changed = t.applyFrame(
    event('turn/end', { reason: { kind: 'error', error: { code: 'AUTH', message: 'bad key' } } }, { seq: 9 }),
    'main',
  )
  assert.equal(changed.length, 2)
  assert.equal(t.get('tool:c1').status, 'stopped')
  assert.equal(t.get('error:9').text, '[AUTH] bad key')
})

test('cards: replay re-opens an expired card under the same key; withdrawal closes it', () => {
  const t = new Transcript()
  const ask = { jsonrpc: '2.0', id: 7, method: 'user-question/ask', params: { requestId: 'r1', sessionId: 'main', questions: [{ id: 'q' }] } }
  t.applyFrame(ask, 'main')
  t.applyFrame({ jsonrpc: '2.0', id: 8, method: 'approval/request', params: { sessionId: 'main', toolName: 'bash', callId: 'c9', reason: 'why' } }, 'main')
  assert.equal(t.expirePending().length, 2)
  assert.equal(t.get('question:r1').status, 'expired')
  t.applyFrame(ask, 'main')
  assert.equal(t.get('question:r1').status, 'pending')
  assert.equal(t.get('question:r1').rpcId, 7)
  assert.equal(t.get('approval:c9').reason, 'why')
  t.applyFrame({ jsonrpc: '2.0', method: 'user-question.cancelled', params: { requestId: 'r1' } }, 'main')
  assert.equal(t.get('question:r1').status, 'withdrawn')
  assert.equal(t.list().length, 2)
})

test('a transcript survives a JSON round trip', () => {
  const t = new Transcript()
  t.applyFrame(event('user/message', { id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }), 'main')
  t.notice('hello')
  const copy = new Transcript(JSON.parse(JSON.stringify(t)))
  assert.deepEqual(copy.list(), t.list())
})

test('model references follow the provider/model convention', () => {
  assert.deepEqual(parseModelRef('deepseek/deepseek-flash'), { provider: 'deepseek-official', model: 'deepseek-flash' })
  assert.deepEqual(parseModelRef('openrouter/a/b'), { provider: 'openrouter', model: 'a/b' })
  assert.throws(() => parseModelRef('x/'))
})
