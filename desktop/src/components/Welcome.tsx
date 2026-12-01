// First-time setup:
// - All-in-one desktop (`defaults.hasBundledAgent`): register or sign in to the Circle account
//   server (`https://circulus.top`), then automatically enroll and pair this Mac's bundled
//   `~/.circle/workspace`-sandboxed agent under the user's account.
// - End-to-end pairing code (`circle://pair?…`) or self-hosted v1 setup code.
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, cleanError, type AppState, type AuthConfigInfo, type ConnectionStatus } from '../bridge'
import { Logo } from '../icons'

export function Welcome({ status, defaults, onPaired }: { status: ConnectionStatus; defaults: AppState['defaults']; onPaired: (next: AppState) => void }) {
  const [mode, setMode] = useState<'account' | 'e2e' | 'gateway'>(defaults.hasBundledAgent ? 'account' : 'e2e')
  const [authTab, setAuthTab] = useState<'login' | 'register'>('register')
  const [cloudUrl, setCloudUrl] = useState(defaults.cloudUrl || 'https://circulus.top')
  const [showAdvancedServer, setShowAdvancedServer] = useState(false)
  const [authCfg, setAuthCfg] = useState<AuthConfigInfo>({ invite_required: false, email_verify_required: false })
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [invite, setInvite] = useState('')
  const [verifyCode, setVerifyCode] = useState('')
  const [awaitingCode, setAwaitingCode] = useState('')
  const [stepHint, setStepHint] = useState('')

  const [address, setAddress] = useState(defaults.address)
  const [code, setCode] = useState('')
  const [name, setName] = useState(defaults.deviceName)
  const [probe, setProbe] = useState<{ cls: string; text: string }>({ cls: '', text: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pairing, setPairing] = useState('')
  const [inspected, setInspected] = useState<{ cls: string; text: string }>({ cls: '', text: '' })

  useEffect(() => {
    if (mode !== 'account') return
    let live = true
    api.authConfig(cloudUrl).then(
      cfg => live && setAuthCfg(cfg),
      () => {},
    )
    return () => {
      live = false
    }
  }, [mode, cloudUrl])

  useEffect(() => {
    const value = pairing.trim()
    if (!value) return setInspected({ cls: '', text: '' })
    let live = true
    api.inspectPairingCode(value).then(
      ({ gateway, fingerprint }) => live && setInspected({ cls: 'ok', text: `✓ 中继 ${gateway} · agent 指纹 ${fingerprint}` }),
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
            (insecure ? `。注意：${baseUrl} 用的是未加密的 http。` : ''),
        })
      } catch (e) {
        setProbe(quiet ? { cls: '', text: '' } : { cls: 'bad', text: cleanError(e) })
      }
    },
    [address],
  )

  useEffect(() => {
    if (mode === 'gateway') void check(true)
  }, [mode, check])

  const submitAccount = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setBusy(true)
    setStepHint('')
    try {
      if (awaitingCode) {
        const next = await api.verifyLocalAgent(cloudUrl, { email, code: verifyCode, deviceName: name }, setStepHint)
        onPaired(next)
        return
      }
      if (authTab === 'login') {
        const next = await api.loginLocalAgent(cloudUrl, { email, password, deviceName: name }, setStepHint)
        onPaired(next)
      } else {
        const out = await api.registerLocalAgent(cloudUrl, { email, password, invite, deviceName: name }, setStepHint)
        if (out.kind === 'code_sent') {
          setAwaitingCode(out.message)
        } else {
          onPaired(out.state)
        }
      }
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
      setStepHint('')
    }
  }

  const submitManual = async (event: FormEvent) => {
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

  return (
    <section className="welcome">
      <div className="welcome-inner">
        <Logo className="empty-logo" />
        <h1>欢迎使用 Circle</h1>
        <p className="muted">
          {defaults.hasBundledAgent
            ? '登录或注册账号后，将自动启动本机 Agent（沙箱锁定在 ~/.circle/workspace）并绑定到你的账号。'
            : '连上你的 Circle 服务器，就能和自己的 agent 对话。'}
        </p>
        {status.phase === 'needs-attention' && <div className="attention">{status.detail ?? '需要重新配对。'}</div>}

        <div className="choice-row">
          {defaults.hasBundledAgent && (
            <button className={`choice${mode === 'account' ? ' selected' : ''}`} type="button" onClick={() => { setMode('account'); setError('') }}>
              <span className="choice-title">本机 Agent（账号登录）</span>
              <span className="choice-sub">注册 / 登录后自动部署并绑定此 Mac 的 Agent</span>
            </button>
          )}
          <button className={`choice${mode === 'e2e' ? ' selected' : ''}`} type="button" onClick={() => { setMode('e2e'); setError('') }}>
            <span className="choice-title">配对码连接</span>
            <span className="choice-sub">连接其他设备或远程服务器上的 Agent</span>
          </button>
          {!defaults.hasBundledAgent && (
            <button className={`choice${mode === 'gateway' ? ' selected' : ''}`} type="button" onClick={() => { setMode('gateway'); setError('') }}>
              <span className="choice-title">连接自部署网关</span>
              <span className="choice-sub">使用服务器地址与一次性设置码</span>
            </button>
          )}
        </div>

        {mode === 'account' ? (
          <form className="setup" autoComplete="off" onSubmit={submitAccount}>
            <div className="choice-row">
              <button
                className={`choice${authTab === 'register' ? ' selected' : ''}`}
                type="button"
                onClick={() => {
                  setAuthTab('register')
                  setAwaitingCode('')
                  setError('')
                }}
              >
                <span className="choice-title">注册新账号</span>
              </button>
              <button
                className={`choice${authTab === 'login' ? ' selected' : ''}`}
                type="button"
                onClick={() => {
                  setAuthTab('login')
                  setAwaitingCode('')
                  setError('')
                }}
              >
                <span className="choice-title">登录已有账号</span>
              </button>
            </div>

            {awaitingCode ? (
              <>
                <div className="field-hint ok">{awaitingCode}</div>
                <label>
                  6 位邮箱验证码
                  <input name="verifyCode" required spellCheck={false} placeholder="123456" value={verifyCode} onChange={e => setVerifyCode(e.target.value)} />
                </label>
              </>
            ) : (
              <>
                <label>
                  邮箱
                  <input name="email" type="email" required spellCheck={false} placeholder="you@example.com" value={email} onChange={e => setEmail(e.target.value)} />
                </label>
                <label>
                  密码
                  <input
                    name="password"
                    type="password"
                    required
                    minLength={authTab === 'register' ? 10 : 1}
                    placeholder={authTab === 'register' ? '至少 10 位，不含邮箱名' : '输入密码'}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                  />
                </label>
                {authTab === 'register' && authCfg.invite_required && (
                  <label>
                    邀请码
                    <input name="invite" required spellCheck={false} placeholder="XXXX-XXXX-XXXX" value={invite} onChange={e => setInvite(e.target.value)} />
                  </label>
                )}
                <label>
                  本机 Agent 名称
                  <input name="name" required spellCheck={false} value={name} onChange={e => setName(e.target.value)} />
                  <span className="field-hint">
                    工作目录默认锁定在 <code>~/.circle/workspace</code>，访问其他文件时会向你弹出授权卡片。
                  </span>
                </label>
                {showAdvancedServer ? (
                  <label>
                    账号服务器
                    <input name="cloudUrl" required spellCheck={false} value={cloudUrl} onChange={e => setCloudUrl(e.target.value)} />
                  </label>
                ) : (
                  <button type="button" className="ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setShowAdvancedServer(true)}>
                    服务器：{cloudUrl}（点击修改）
                  </button>
                )}
              </>
            )}

            {stepHint && <div className="field-hint ok">{stepHint}</div>}
            {error && <div className="setup-error">{error}</div>}
            <button type="submit" className="primary wide" disabled={busy}>
              {busy ? stepHint || '处理中…' : awaitingCode ? '验证并启动本机 Agent' : authTab === 'register' ? '注册并启动本机 Agent' : '登录并连接本机 Agent'}
            </button>
          </form>
        ) : mode === 'e2e' ? (
          <form className="setup" autoComplete="off" onSubmit={submitManual}>
            <label>
              配对码
              <input name="pairing" required spellCheck={false} placeholder="circle://pair?v=1&g=…" value={pairing} onChange={e => setPairing(e.target.value)} />
              <span className={`field-hint ${inspected.cls}`}>
                {inspected.text || (
                  <>
                    输入远程 Agent 的 <code>circle://pair?…</code> 配对码；或切换到「连接自部署网关」使用设置码。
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
            {defaults.hasBundledAgent && (
              <button type="button" className="ghost" onClick={() => setMode('gateway')}>
                改用 v1 自部署设置码连接
              </button>
            )}
          </form>
        ) : (
          <form className="setup" autoComplete="off" onSubmit={submitManual}>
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
