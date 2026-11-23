// First-time setup: server address (checked as you go), setup code, device name.
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, cleanError, type AppState, type ConnectionStatus } from '../bridge'
import { Logo } from '../icons'

export function Welcome({ status, defaults, onPaired }: { status: ConnectionStatus; defaults: AppState['defaults']; onPaired: (next: AppState) => void }) {
  const [address, setAddress] = useState(defaults.address)
  const [code, setCode] = useState('')
  const [name, setName] = useState(defaults.deviceName)
  const [probe, setProbe] = useState<{ cls: string; text: string }>({ cls: '', text: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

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
      const next = await api.pair(address, code, name)
      setCode('')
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
        <p className="muted">连上你的 Circle 服务器，就能和自己的 agent 对话。</p>
        {status.phase === 'needs-attention' && <div className="attention">{status.detail ?? '需要重新配对。'}</div>}

        <div className="choice-row">
          <button className="choice" type="button" disabled title="即将推出">
            <span className="choice-title">登录 Circle</span>
            <span className="choice-sub">即将推出</span>
          </button>
          <button className="choice selected" type="button">
            <span className="choice-title">连接自己部署的 Circle</span>
            <span className="choice-sub">docker compose 起的服务器</span>
          </button>
        </div>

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
      </div>
    </section>
  )
}
