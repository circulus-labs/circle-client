// Cloud account client (`https://circulus.top/api/*`): registration, sign-in, and automatic
// enrollment of this Mac's bundled local agent under the signed-in user's account.

export interface AuthConfig {
  invite_required: boolean
  email_verify_required: boolean
}

export interface AuthTokens {
  user: { id: string; email: string }
  access_token: string
  refresh_token: string
  expires_in: number
  refresh_expires_in: number
}

export type RegisterResult =
  | { kind: 'code_sent'; message: string }
  | { kind: 'verified'; tokens: AuthTokens }

export interface EnrolledAgent {
  agent: { id: string; name: string; kind: string; created_at: string }
  relay_url: string
  relay_public_url: string
  relay_token: string
  access_token: string
}

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string; detail?: unknown; error?: string }
    if (typeof body.message === 'string' && body.message) return body.message
    if (typeof body.detail === 'string' && body.detail) return body.detail
    if (Array.isArray(body.detail) && body.detail[0]?.msg) return String(body.detail[0].msg)
    if (typeof body.error === 'string' && body.error) return body.error
  } catch {
    // non-json error
  }
  return `请求失败（HTTP ${res.status}）`
}

export function cleanCloudUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

export async function fetchAuthConfig(fetchImpl: typeof fetch, serverUrl: string): Promise<AuthConfig> {
  const res = await fetchImpl(`${cleanCloudUrl(serverUrl)}/api/auth/config`)
  if (!res.ok) throw new Error(await readError(res))
  return (await res.json()) as AuthConfig
}

export async function registerAccount(
  fetchImpl: typeof fetch,
  serverUrl: string,
  input: { email: string; password: string; invite?: string },
): Promise<RegisterResult> {
  const res = await fetchImpl(`${cleanCloudUrl(serverUrl)}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: input.email.trim(),
      password: input.password,
      ...(input.invite?.trim() ? { invite: input.invite.trim() } : {}),
    }),
  })
  if (!res.ok) throw new Error(await readError(res))
  const body = (await res.json()) as Record<string, unknown>
  if (res.status === 201 || body.status === 'verified') {
    return { kind: 'verified', tokens: body as unknown as AuthTokens }
  }
  return { kind: 'code_sent', message: String(body.message ?? '验证码已发送。') }
}

export async function verifyRegistration(
  fetchImpl: typeof fetch,
  serverUrl: string,
  input: { email: string; code: string },
): Promise<AuthTokens> {
  const res = await fetchImpl(`${cleanCloudUrl(serverUrl)}/api/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: input.email.trim(), code: input.code.trim() }),
  })
  if (!res.ok) throw new Error(await readError(res))
  return (await res.json()) as AuthTokens
}

export async function loginAccount(
  fetchImpl: typeof fetch,
  serverUrl: string,
  input: { email: string; password: string },
): Promise<AuthTokens> {
  const res = await fetchImpl(`${cleanCloudUrl(serverUrl)}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: input.email.trim(), password: input.password }),
  })
  if (!res.ok) throw new Error(await readError(res))
  return (await res.json()) as AuthTokens
}

export async function enrollDesktopAgent(
  fetchImpl: typeof fetch,
  serverUrl: string,
  accessToken: string,
  deviceName: string,
): Promise<EnrolledAgent> {
  const res = await fetchImpl(`${cleanCloudUrl(serverUrl)}/api/agents`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name: deviceName.trim() || 'Mac Desktop Agent', kind: 'desktop' }),
  })
  if (!res.ok) throw new Error(await readError(res))
  return (await res.json()) as EnrolledAgent
}
