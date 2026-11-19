// Folds dsh SDK frames (as relayed by agent-host) into a flat list of display items.
// The SDK has no history call — `session/resume` only streams new events — so the client keeps
// this list itself and persists it. Items are keyed so that replays and updates merge in place:
//
//   msg:<message id>        user / assistant messages
//   tool:<call id>          a tool call and, later, its result
//   question:<request id>   user-question/ask card
//   approval:<call id>      approval/request card
//   error:<seq> / notice:…  failures and runtime notices

const RESULT_LIMIT = 6000

const textOf = content =>
  (content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('')

const parseArgs = raw => {
  if (typeof raw !== 'string') return raw ?? {}
  try {
    return JSON.parse(raw)
  } catch {
    return { raw }
  }
}

const clip = text => (text.length > RESULT_LIMIT ? `${text.slice(0, RESULT_LIMIT)}\n… (${text.length - RESULT_LIMIT} more characters)` : text)

export class Transcript {
  #items = new Map()
  #order = []
  #notices = 0

  constructor(items = []) {
    for (const item of items) {
      if (!item?.key || this.#items.has(item.key)) continue
      this.#items.set(item.key, item)
      this.#order.push(item.key)
    }
  }

  get(key) {
    return this.#items.get(key)
  }

  list() {
    return this.#order.map(key => this.#items.get(key))
  }

  toJSON() {
    return this.list()
  }

  upsert(key, patch, time = Date.now()) {
    const previous = this.#items.get(key)
    const next = { ...previous, ...patch, key, time: previous?.time ?? time }
    if (!previous) this.#order.push(key)
    this.#items.set(key, next)
    return next
  }

  notice(text, level = 'info', time = Date.now()) {
    return this.upsert(`notice:${time}:${this.#notices++}`, { kind: 'notice', level, text }, time)
  }

  /** Cards opened on an earlier connection can no longer be answered; agent-host replays live ones. */
  expirePending() {
    const changed = []
    for (const item of this.list()) {
      if ((item.kind === 'question' || item.kind === 'approval') && item.status === 'pending') {
        changed.push(this.upsert(item.key, { status: 'expired' }))
      }
    }
    return changed
  }

  /** @returns the items that changed (empty when the frame is not shown). */
  applyFrame(frame, sessionId) {
    const params = frame?.params ?? {}
    switch (frame?.method) {
      case 'session.event':
        return params.sessionId === sessionId && params.event ? this.#applyEvent(params.event) : []
      case 'user-question/ask':
        if (params.sessionId && params.sessionId !== sessionId) return []
        return [
          this.upsert(`question:${params.requestId ?? frame.id}`, {
            kind: 'question',
            rpcId: frame.id,
            requestId: params.requestId,
            questions: params.questions ?? [],
            status: 'pending',
          }),
        ]
      case 'user-question.cancelled': {
        const item = this.list().find(entry => entry.kind === 'question' && entry.requestId === params.requestId)
        return item && item.status === 'pending' ? [this.upsert(item.key, { status: 'withdrawn' })] : []
      }
      case 'approval/request':
        if (params.sessionId && params.sessionId !== sessionId) return []
        return [
          this.upsert(`approval:${params.callId ?? frame.id}`, {
            kind: 'approval',
            rpcId: frame.id,
            toolName: params.toolName,
            reason: params.reason ?? '',
            status: 'pending',
          }),
        ]
      case 'circle/runtime.exited':
        return [this.notice(`agent 运行时退出了（${JSON.stringify(params)}），正在重启…`, 'warn')]
      case 'circle/runtime.started':
        return params.restarts > 0 ? [this.notice('agent 运行时已重启，会话已恢复。')] : []
      case 'circle/backlog.dropped':
        return [this.notice(`离线期间有 ${params.count} 条事件被丢弃。`, 'warn')]
      default:
        return []
    }
  }

  #applyEvent(event) {
    const data = event.data ?? {}
    const time = event.time ?? Date.now()
    switch (event.type) {
      case 'user/message':
        if (data.source?.kind !== 'user') return []
        return [this.upsert(`msg:${data.id}`, { kind: 'user', text: textOf(data.content), pending: false }, time)]
      case 'assistant/message': {
        const message = data.message ?? {}
        const text = textOf(message.content)
        const reasoning = (message.content ?? [])
          .filter(block => block?.type === 'reasoning')
          .map(block => block.text ?? '')
          .join('')
          .trim()
        if (!text.trim() && !reasoning) return []
        return [this.upsert(`msg:${message.id}`, { kind: 'assistant', text, reasoning }, time)]
      }
      case 'tool/call':
        return [
          this.upsert(
            `tool:${data.callId}`,
            {
              kind: 'tool',
              name: data.name,
              args: parseArgs(data.arguments),
              status: 'running',
              hidden: data.name === 'ask_user_question',
            },
            time,
          ),
        ]
      case 'tool/result': {
        const message = data.message ?? {}
        const callId = message.toolCallId ?? message.source?.callId
        if (!callId) return []
        return [
          this.upsert(
            `tool:${callId}`,
            { kind: 'tool', result: clip(textOf(message.content)), isError: message.isError === true, status: 'done' },
            time,
          ),
        ]
      }
      case 'turn/end': {
        // Tools still marked running when the turn ends will never report a result.
        const changed = this.list()
          .filter(item => item.kind === 'tool' && item.status === 'running')
          .map(item => this.upsert(item.key, { status: 'stopped' }))
        const reason = data.reason ?? {}
        if (reason.kind !== 'error') return changed
        const error = reason.error ?? {}
        const text = `${error.code ? `[${error.code}] ` : ''}${error.message ?? JSON.stringify(reason)}`
        return [...changed, this.upsert(`error:${event.seq ?? time}`, { kind: 'error', text }, time)]
      }
      default:
        return []
    }
  }
}
