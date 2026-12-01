// First-time setup. Ways in:
// - end-to-end encrypted (plan B): a circle://pair code from the agent; the relay in between
//   cannot read anything. The code's agent fingerprint is shown before connecting.
// - a self-hosted gateway: server address (checked as you go), setup code, device name.
// - a Circle account (circle-server): sign in or register. Where the app carries its own agent
//   (macOS), signing in also adds that agent to the account, starts it and pairs with it.
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, cleanError, type Account, type AppState, type ConnectionStatus } from '../bridge'
import { Logo } from '../icons'
import { AccountCard, AccountForms } from './Account'

export function Welcome({
  status,
  defaults,
  account,
  onPaired,
}: {
  status: ConnectionStatus
  defaults: AppState['defaults']
  account: Account | null
  onPaired: (next: AppState) => void
}) {
  const [address, setAddress] = useState(defaults.address)
  const [code, setCode] = useState('')
  const [name, setName] = useState(defaults.deviceName)
  const [probe, setProbe] = useState<{ cls: string; text: string }>({ cls: '', text: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<'e2e' | 'gateway' | 'account'>(defaults.localAgent ? 'account' : 'e2e')
  const [step, setStep] = useState('')
  const [pairing, setPairing] = useState('')
  const [inspected, setInspected] = useState<{ cls: string; text: string }>({ cls: '', text: '' })

  useEffect(() => {
    const value = pairing.trim()
    if (!value) return setInspected({ cls: '', text: '' })
    let live = true
    api.inspectPairingCode(value).then(
      ({ gateway, fingerprint }) => live && setInspected({ cls: 'ok', text: `✓ 中继 ${gateway} · agent 指纹 ${fingerprint}（和 agent 日志里的对一下）` }),
      () => live && setInspected({ cls: 'bad', text: '这不是 Circle 的配对码：应该以 circle://pair? 开头' }),
    )
    return () => {
      live = false
    }
  }, [pairing])

  const check = useCallback(
    async (quiet: boolean) => {
      const value = address.trim()
      if (!value) return
      setProbe({ cls: '', text: '检查中…' })
      try {
        const { baseUrl, info, insecure } = await api.probe(value)
        setProbe({
          cls: insecure ? 'warn' : 'ok',
          text:
            `✓ 找到 Circle 服务器（${info.mode === 'single-user' ? '自部署' : '云'}，版本 ${info.version}）` +
            (insecure ? `。注意：${baseUrl} 用的是未加密的 http，配对码和对话会明文传输。` : ''),
        })
      } catch (e) {
        setProbe(quiet ? { cls: '', text: '' } : { cls: 'bad', text: cleanError(e) })
      }
    },
    [address],
  )

  // Check the prefilled address once, quietly.
  useEffect(() => void check(true), [])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const next = mode === 'e2e' ? await api.pairE2E(pairing, name) : await api.pair(address, code, name)
      setCode('')
      setPairing('')
      onPaired(next)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  const connectLocal = async () => {
    setError('')
    setBusy(true)
    try {
      onPaired(await api.connectLocalAgent(name, setStep))
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setStep('')
      setBusy(false)
    }
  }

  return (
    <section className="welcome">
      <div className="welcome-inner">
        <Logo className="empty-logo" />
        <h1>欢迎使用 Circle</h1>
        <p className="muted">
          {defaults.localAgent
            ? '登录后，这台 Mac 上的 agent 会登记到你的账号并启动。它只能在 ~/.circle/workspace 里工作，碰别的文件前会先问你。'
            : '连上你的 Circle 服务器，就能和自己的 agent 对话。'}
        </p>
        {account && mode !== 'account' && (
          <p className="muted small account-line">
            Circle 账号：{account.user.email}
          </p>
        )}
        {status.phase === 'needs-attention' && <div className="attention">{status.detail ?? '需要重新配对。'}</div>}

        <div className="choice-row three">
          <button className={`choice${mode === 'e2e' ? ' selected' : ''}`} type="button" onClick={() => setMode('e2e')}>
            <span className="choice-title">端到端加密</span>
            <span className="choice-sub">用 agent 给的配对码，中继看不到内容</span>
          </button>
          <button className={`choice${mode === 'gateway' ? ' selected' : ''}`} type="button" onClick={() => setMode('gateway')}>
            <span className="choice-title">自己部署的 Circle</span>
            <span className="choice-sub">docker compose 起的服务器，用设置码</span>
          </button>
          <button className={`choice${mode === 'account' ? ' selected' : ''}`} type="button" onClick={() => setMode('account')}>
            <span className="choice-title">Circle 账号</span>
            <span className="choice-sub">{account ? account.user.email : '登录或注册'}</span>
          </button>
        </div>

        {mode === 'account' ? (
          account ? (
            <AccountCard account={account}>
              {defaults.localAgent ? (
                <>
                  {step && <p className="account-next">{step}</p>}
                  {error && <div className="setup-error">{error}</div>}
                  <button type="button" className="primary wide" disabled={busy} onClick={() => void connectLocal()}>
                    {busy ? '请稍候…' : '启动并连接本机 agent'}
                  </button>
                </>
              ) : (
              <><p className="account-next">
                已经登录。用账号直接连上自己的 agent 还在开发中（要等网关支持账号）；现在先用 agent 给的配对码连接，账号会保留在这台设备上。
              </p>
              <button type="button" className="primary wide" onClick={() => setMode('e2e')}>
                用配对码连接 agent
              </button></>
              )}
            </AccountCard>
          ) : (
            <AccountForms defaultServer={defaults.accountServer} onSignedIn={defaults.localAgent ? () => void connectLocal() : undefined} />
          )
        ) : mode === 'e2e' ? (
          <form className="setup" autoComplete="off" onSubmit={submit}>
            <label>
              配对码
              <input name="pairing" required spellCheck={false} placeholder="circle://pair?v=1&g=…" value={pairing} onChange={e => setPairing(e.target.value)} />
              <span className={`field-hint ${inspected.cls}`}>
                {inspected.text || (
                  <>
                    在 agent 所在的机器上运行 <code>docker compose -f compose.e2e.yaml logs agent</code>，复制 <code>circle://pair?…</code> 那一行；已经配对的设备可以在 设置 → 通用 → 添加设备 生成新的。配对码只能用一次。
                  </>
                )}
              </span>
            </label>
            <label>
              这台设备的名字
              <input name="name" required spellCheck={false} value={name} onChange={e => setName(e.target.value)} />
            </label>
            {error && <div className="setup-error">{error}</div>}
            <button type="submit" className="primary wide" disabled={busy || inspected.cls === 'bad'}>
              {busy ? '配对中…' : '配对并连接'}
            </button>
          </form>
        ) : (
        <form className="setup" autoComplete="off" onSubmit={submit}>
          <label>
            服务器地址
            <div className="inline">
              <input name="address" required spellCheck={false} placeholder="http://127.0.0.1:8080" value={address} onChange={e => setAddress(e.target.value)} onBlur={() => void check(false)} />
              <button type="button" className="ghost" onClick={() => void check(false)}>
                检查
              </button>
            </div>
            <span className={`field-hint ${probe.cls}`}>{probe.text}</span>
          </label>
          <label>
            设置码
            <input name="code" required spellCheck={false} placeholder="XXXX-XXXX-XXXX" value={code} onChange={e => setCode(e.target.value)} />
            <span className="field-hint">
              在服务器上运行 <code>docker compose logs gateway</code> 找首次启动打印的设置码，或用 <code>docker compose exec gateway circle-gateway setup-code</code>{' '}
              生成一个新的。设置码只能用一次。
            </span>
          </label>
          <label>
            这台设备的名字
            <input name="name" required spellCheck={false} value={name} onChange={e => setName(e.target.value)} />
          </label>
          {error && <div className="setup-error">{error}</div>}
          <button type="submit" className="primary wide" disabled={busy}>
            {busy ? '连接中…' : '连接'}
          </button>
        </form>
        )}
      </div>
    </section>
  )
}
