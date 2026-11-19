// HTTP part of the Circle client protocol (see @circle/protocol and circle-docs/architecture.md).
import type { ConnectorInfo, ConnectResponse, DeviceInfo, HistoryResponse, InfoResponse, PairResponse, ToolPolicy, ToolPolicyRequest } from '@circle/protocol'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** Thrown when the address does not answer like a Circle gateway at all. */
export class NotAGatewayError extends Error {}

export class GatewayApi {
  constructor(
    readonly baseUrl: string,
    private readonly token: string | undefined,
    private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  /** GET /v1/info. Rejects with NotAGatewayError when something else (or nothing) answers. */
  async info(timeoutMs = 5000): Promise<InfoResponse> {
    let res: Response
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v1/info`, { signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      throw new NotAGatewayError(`连不上 ${this.baseUrl}：${(error as Error).message}`)
    }
    const body = (await res.json().catch(() => undefined)) as InfoResponse | undefined
    if (!res.ok || body?.service !== 'circle-gateway') throw new NotAGatewayError(`${this.baseUrl} 不是 Circle 服务器`)
    return body
  }

  pair(setupCode: string, deviceName: string, platform: string): Promise<PairResponse> {
    return this.request('POST', '/v1/pair', { setupCode, deviceName, platform })
  }

  async devices(): Promise<DeviceInfo[]> {
    return (await this.request<{ devices: DeviceInfo[] }>('GET', '/v1/devices')).devices
  }

  async revoke(deviceId: string): Promise<void> {
    await this.request('DELETE', `/v1/devices/${encodeURIComponent(deviceId)}`)
  }

  async connectors(): Promise<ConnectorInfo[]> {
    return (await this.request<{ connectors: ConnectorInfo[] }>('GET', '/v1/connectors')).connectors
  }

  /** Starts authorizing a connector; open the returned URL in the user's browser. */
  connect(id: string): Promise<ConnectResponse> {
    return this.request('POST', `/v1/connectors/${encodeURIComponent(id)}/connect`)
  }

  /** Sets how one of a connector's tools may run; returns the connector's updated info. */
  setToolPolicy(id: string, tool: string, policy: ToolPolicy): Promise<ConnectorInfo> {
    const body: ToolPolicyRequest = { policy }
    return this.request('PUT', `/v1/connectors/${encodeURIComponent(id)}/tools/${encodeURIComponent(tool)}`, body)
  }

  async disconnect(id: string): Promise<void> {
    await this.request('DELETE', `/v1/connectors/${encodeURIComponent(id)}`)
  }

  history(since: number, limit = 200): Promise<HistoryResponse> {
    return this.request('GET', `/v1/history?since=${since}&limit=${limit}`)
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {}
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    let res: Response
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15_000),
      })
    } catch (error) {
      throw new ApiError(0, `连不上服务器：${(error as Error).message}`)
    }
    const data = (await res.json().catch(() => ({}))) as any
    if (!res.ok) throw new ApiError(res.status, data?.message ?? data?.error ?? `HTTP ${res.status}`)
    return data as T
  }
}
