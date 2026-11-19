// Connection to one circle-agent container (agent-host → dsh SDK protocol). It stands in for
// the future Circle gateway: authenticate, initialize once, resume the single session, forward
// every frame, and reconnect when the link drops.

import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { parseModelRef } from './model-ref.js'

const ALREADY_INITIALIZED = -32002
const REPLACED = 4000

export class AgentClient extends EventEmitter {
  /** @param {{ url: string, token: string, modelRef: string, sessionId: string, cwd?: string }} options */
  constructor(options) {
    super()
    this.options = { cwd: '/workspace', ...options }
    this.ws = null
    this.nextId = 1
    this.pending = new Map()
    this.stopped = true
    this.retryDelay = 1000
    this.retryTimer = null
    this.handshakes = 0
    this.state = { connection: 'idle', detail: '', agent: 'idle', route: null }
  }

  get connected() {
    return this.state.connection === 'connected'
  }

  start() {
    this.stopped = false
    let route
    try {
      route = parseModelRef(this.options.modelRef)
    } catch (error) {
      return this.#setState({ connection: 'error', detail: error.message })
    }
    this.#setState({ route })
    this.#connect()
  }

  stop() {
    this.stopped = true
    clearTimeout(this.retryTimer)
    this.#rejectPending(new Error('client stopped'))
    if (this.ws) {
      this.ws.removeAllListeners()
      this.ws.on('error', () => {})
      this.ws.close(1000)
      this.ws = null
    }
    this.#setState({ connection: 'idle', detail: '', agent: 'idle' })
  }

  /** Sends user input. `session/query` also routes /compact, /plan, /goal, /permission. */
  async send(text) {
    if (!this.connected) throw new Error('not connected')
    return this.request('session/query', {
      sessionId: this.options.sessionId,
      contentBlocks: [{ type: 'text', text }],
    })
  }

  /** Answers a runtime request (user-question/ask, approval/request). */
  respond(rpcId, result) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error('not connected')
    this.ws.send(JSON.stringify({ jsonrpc: '2.0', id: rpcId, result }))
  }

  request(method, params) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return reject(new Error('not connected'))
      const id = this.nextId++
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }

  #setState(patch) {
    this.state = { ...this.state, ...patch }
    this.emit('status', this.state)
  }

  #rejectPending(error) {
    for (const { reject } of this.pending.values()) reject(error)
    this.pending.clear()
  }

  #connect() {
    const { url, token } = this.options
    this.#setState({ connection: 'connecting', detail: url })
    const ws = new WebSocket(url, token ? { headers: { authorization: `Bearer ${token}` } } : {})
    this.ws = ws
    ws.on('open', () => {
      this.retryDelay = 1000
      this.emit('connected')
      void this.#handshake()
    })
    ws.on('message', data => this.#onFrame(data))
    ws.on('error', error => {
      if (/\b401\b/.test(error.message)) {
        this.stopped = true
        this.#setState({ connection: 'error', detail: 'token 被拒绝（401）：检查设置里的 Agent token' })
      } else if (!this.stopped) {
        this.#setState({ connection: 'disconnected', detail: error.message })
      }
    })
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return
      this.ws = null
      this.#rejectPending(new Error('connection closed'))
      if (this.stopped) return
      if (code === REPLACED) {
        this.stopped = true
        this.#setState({ connection: 'replaced', detail: '另一个客户端（例如 probe）连上了这个容器', agent: 'idle' })
        return
      }
      this.#setState({ connection: 'disconnected', detail: reason.toString() || `连接断开（${code}）`, agent: 'idle' })
      this.retryTimer = setTimeout(() => this.#connect(), this.retryDelay)
      this.retryDelay = Math.min(this.retryDelay * 2, 10_000)
    })
  }

  async #handshake() {
    const handshake = ++this.handshakes
    const { cwd, sessionId } = this.options
    try {
      await this.request('initialize', {
        cwd,
        ...this.state.route,
        approvalRequests: true,
        capabilities: { userQuestions: true },
      })
    } catch (error) {
      if (handshake !== this.handshakes) return
      const detail =
        error.code === ALREADY_INITIALIZED
          ? '这个容器已经用别的模型初始化过；改回原模型，或运行 docker compose restart 后重连'
          : `初始化失败：${error.message}`
      this.stopped = true
      this.ws?.close(1000)
      return this.#setState({ connection: 'error', detail })
    }
    // Resume fails harmlessly when the session is new ("not found") or already open in this runtime.
    await this.request('session/resume', { sessionId }).catch(() => {})
    if (handshake !== this.handshakes) return
    this.#setState({ connection: 'connected', detail: '' })
  }

  #onFrame(data) {
    let frame
    try {
      frame = JSON.parse(data.toString())
    } catch {
      return
    }
    if (frame.id !== undefined && frame.method === undefined) {
      const waiter = this.pending.get(frame.id)
      this.pending.delete(frame.id)
      if (!waiter) return
      if (frame.error) waiter.reject(Object.assign(new Error(frame.error.message), { code: frame.error.code }))
      else waiter.resolve(frame.result)
      return
    }
    if (frame.method === 'session.status' && frame.params?.sessionId === this.options.sessionId) {
      this.#setState({ agent: frame.params.status })
    }
    if (frame.method === 'circle/runtime.exited') this.#setState({ agent: 'idle' })
    // A restarted runtime forgets initialize and the open session; redo the handshake.
    if (frame.method === 'circle/runtime.started' && frame.params?.restarts > 0 && this.connected) {
      this.#setState({ connection: 'connecting', detail: '运行时已重启，正在重新初始化' })
      void this.#handshake()
    }
    this.emit('frame', frame)
  }
}
