// End-to-end encrypted transport (plan B, circle-docs/e2e-relay.md). For a device paired with a
// pairing code, the gateway is only a relay: every HTTP request and WebSocket frame of the client
// protocol goes through one Noise channel to the agent's own home server. This file gives core
// the same `fetch` and `openSocket` it uses for a plain gateway, built on that channel, so
// GatewayApi and CircleClient do not change.
import { E2EClient, E2EError, type DeviceState, type TunnelSocket, type WebSocketConstructor } from '@circle/e2e'

const CONNECT_TIMEOUT_MS = 10_000
/** CircleClient closes with these when it hears nothing: no `ready`, or silence after it. */
const DEAD = new Set([4100, 4101])

export class E2ETransport {
  private client: E2EClient | undefined
  private connecting: Promise<E2EClient> | undefined
  private closed = false

  constructor(
    private readonly state: DeviceState,
    private readonly WebSocketImpl?: WebSocketConstructor,
    initial?: E2EClient,
  ) {
    if (initial) this.adopt(initial)
  }

  /** The live channel, connecting (or reconnecting) first when needed. */
  ensure(): Promise<E2EClient> {
    if (this.closed) return Promise.reject(new E2EError('closed', 'closed'))
    if (this.client) return Promise.resolve(this.client)
    this.connecting ??= E2EClient.connect(this.state, { timeoutMs: CONNECT_TIMEOUT_MS, ...(this.WebSocketImpl ? { WebSocket: this.WebSocketImpl } : {}) })
      .then(client => {
        if (this.closed) {
          client.close()
          throw new E2EError('closed', 'closed')
        }
        return this.adopt(client)
      })
      .finally(() => {
        this.connecting = undefined
      })
    return this.connecting
  }

  close(): void {
    this.closed = true
    this.client?.close()
    this.client = undefined
  }

  /** fetch() for GatewayApi: the URL's path and query go to the home server, the host is ignored. */
  readonly fetch = (async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const signal = init.signal ?? undefined
    if (signal?.aborted) throw abortError()
    const work = (async () => {
      let client: E2EClient
      try {
        client = await this.ensure()
      } catch (error) {
        // The agent refused this device's key: answer like a server that no longer knows the device.
        if (error instanceof E2EError && (error.code === 'rejected' || error.code === 'unauthorized')) return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
        throw new TypeError(describe(error))
      }
      const res = await client.request((init.method ?? 'GET').toUpperCase(), url.pathname + url.search, {
        headers: pickHeaders(init.headers),
        ...(init.body != null ? { body: await bodyBytes(init.body) } : {}),
      })
      const empty = res.status === 204 || res.status === 304 || res.status < 200
      return new Response(empty ? null : (res.body as BodyInit), { status: res.status, headers: res.headers })
    })()
    if (!signal) return work
    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => reject(abortError())
      signal.addEventListener('abort', onAbort, { once: true })
      work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
    })
  }) as typeof fetch

  /** openSocket() for CircleClient: a browser-WebSocket look-alike over the channel. */
  readonly openSocket = (url: string): WebSocket => new DeferredSocket(this, new URL(url).pathname) as unknown as WebSocket

  /** Gives up a channel that no longer answers; the next ensure() opens a new one. Its sockets close at once. */
  drop(client: E2EClient): void {
    if (this.client === client) this.client = undefined
    client.close()
  }

  private adopt(client: E2EClient): E2EClient {
    this.client = client
    client.onclose = () => {
      if (this.client === client) this.client = undefined
    }
    return client
  }
}

/** Looks like a browser WebSocket from the start; the tunnelled socket opens once the channel is up. */
class DeferredSocket {
  readyState = 0
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  private inner: TunnelSocket | undefined
  private client: E2EClient | undefined
  private abandoned = false

  constructor(
    private readonly transport: E2ETransport,
    path: string,
  ) {
    transport.ensure().then(
      client => {
        if (this.abandoned) return
        this.client = client
        const inner = client.socket(path)
        this.inner = inner
        inner.onopen = () => {
          this.readyState = 1
          this.onopen?.({})
        }
        inner.onmessage = event => this.onmessage?.(event)
        inner.onclose = event => this.finish(event.code, event.reason)
      },
      error => {
        this.onerror?.(error)
        // 4001 is what a gateway sends a revoked device; CircleClient signs out on it.
        this.finish(error instanceof E2EError && (error.code === 'rejected' || error.code === 'unauthorized') ? 4001 : 1006, describe(error))
      },
    )
  }

  send(data: string): void {
    if (this.readyState === 1) this.inner?.send(data)
  }

  close(code = 1000, reason = ''): void {
    if (!this.inner) {
      this.abandoned = true
      this.finish(code, reason)
      return
    }
    // The other side has gone quiet. Closing the tunnelled socket would send a frame into the dead
    // channel and wait for an answer that never comes, so the whole channel goes.
    if (DEAD.has(code) && this.client) return this.transport.drop(this.client)
    this.readyState = 2
    this.inner.close(code, reason)
  }

  private finish(code: number, reason: string): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({ code, reason })
  }
}

function describe(error: unknown): string {
  if (error instanceof E2EError) {
    switch (error.code) {
      case 'offline':
        return 'agent 不在线'
      case 'rejected':
        return 'agent 不认这台设备了，请重新配对'
      case 'unauthorized':
        return '中继不认这台设备了，请重新配对'
      case 'timeout':
        return 'agent 没有回应'
      default:
        return `连不上中继：${error.message}`
    }
  }
  return String((error as Error)?.message ?? error)
}

const abortError = () => new DOMException('The operation was aborted.', 'AbortError')

function pickHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers) return out
  new Headers(headers).forEach((value, name) => {
    if (name === 'content-type' || name === 'accept') out[name] = value
  })
  return out
}

async function bodyBytes(body: BodyInit): Promise<Uint8Array> {
  if (typeof body === 'string') return new TextEncoder().encode(body)
  if (body instanceof Uint8Array) return body
  if (body instanceof ArrayBuffer) return new Uint8Array(body)
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
  if (typeof Blob !== 'undefined' && body instanceof Blob) return new Uint8Array(await body.arrayBuffer())
  return new Uint8Array(await new Response(body).arrayBuffer())
}
