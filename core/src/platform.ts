// What a platform (desktop, web, mobile) provides to the core. The core never touches disk,
// keychains or sockets directly; see docs/connection-state.md §3.
import type { WebSocketConstructor } from '@circle/e2e'

/** Device credential storage: OS keychain on desktop/mobile. Values are small strings. */
export interface SecretStore {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

/** Small JSON documents (configuration). */
export interface KeyValueStore {
  get<T>(key: string): Promise<T | undefined>
  set<T>(key: string, value: T): Promise<void>
  delete(key: string): Promise<void>
}

/** Larger JSON documents that may be thrown away (history cache). */
export type CacheStore = KeyValueStore

/**
 * Opens a client WebSocket to the gateway. Native platforms send the device credential as
 * `Authorization: Bearer`; browsers offer it as the `circle.auth.<token>` subprotocol.
 * The returned object must behave like the browser WebSocket (onopen/onmessage/onclose/onerror).
 */
export type SocketFactory = (url: string, token: string) => WebSocket

export interface Platform {
  secrets: SecretStore
  kv: KeyValueStore
  cache: CacheStore
  openSocket: SocketFactory
  /** Defaults to globalThis.fetch. */
  fetch?: typeof fetch
  /**
   * A browser-style WebSocket that carries binary frames and subprotocols, for the end-to-end
   * encrypted connection through a relay (devices paired with a pairing code). Defaults to
   * globalThis.WebSocket.
   */
  relaySocket?: WebSocketConstructor
  /** Shown to the gateway in `hello` and as the default device name. */
  client: { name: string; version: string; platform: string }
}

/** Minimal typed event emitter that works on every platform. */
export class Emitter<Events extends Record<string, unknown>> {
  private readonly listeners = new Map<keyof Events, Set<(payload: any) => void>>()

  on<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): () => void {
    let set = this.listeners.get(event)
    if (!set) this.listeners.set(event, (set = new Set()))
    set.add(listener)
    return () => set!.delete(listener)
  }

  protected emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload)
  }
}
