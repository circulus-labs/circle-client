// First-time setup. Ways in:
// - end-to-end encrypted (plan B): a circle://pair code from the agent; the relay in between
//   cannot read anything. The code's agent fingerprint is shown before connecting.
// - a self-hosted gateway: server address (checked as you go), setup code, device name.
// - the agent this app carries (macOS): nothing to choose or fill in. The app starts it and pairs
//   with it on loopback by itself (LocalStart); the relay is only for other devices.
// Phones scan the pairing code (or get it from the system camera as a circle:// link).
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { api, cleanError, type AppState, type ConnectionStatus } from '../bridge'
import { Logo } from '../icons'

/** The Mac with its bundled agent: starts it and connects right away; a retry if that fails. */
function LocalStart({ status, deviceName, onPaired }: { status: ConnectionStatus; deviceName: string; onPaired: (next: AppState) => void }) {
  const [step, setStep] = useState('正在启动本机 agent…')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    setError('')
    api.connectLocalAgent(deviceName, s => live && setStep(s)).then(
      next => live && onPaired(next),
      e => live && setError(cleanError(e)),
    )
    return () => {
      live = false
    }
  }, [attempt])

  return (
    <section className="welcome">
      <div className="welcome-inner">
        <Logo className="empty-logo" />
        <h1>欢迎使用 Circle</h1>
        <p className="muted">你的 agent 就跑在这台 Mac 上，这个窗口直接和它通信，不经过网络。它只能在 ~/.circle/workspace 里工作，碰别的文件前会先问你。</p>
        {status.phase === 'needs-attention' && !error && <div className="attention">{status.detail ?? '正在重新连接本机 agent。'}</div>}
        <div className="setup">
          {error ? (
            <>
              <div className="setup-error">{error}</div>
              <button type="button" className="primary wide" onClick={() => setAttempt(a => a + 1)}>
                重试
              </button>
            </>
          ) : (
            <div className="local-step">{step}</div>
          )}
          <span className="field-hint">手机之后在 设置 → 通用 → 添加设备 扫码连上来，手机那边端到端加密，中继看不到。</span>
        </div>
      </div>
    </section>
  )
}

export function Welcome({
  status,
  defaults,
  onPaired,
}: {
  status: ConnectionStatus
  defaults: AppState['defaults']
  onPaired: (next: AppState) => void
}) {
  if (defaults.localAgent) return <LocalStart status={status} deviceName={defaults.deviceName} onPaired={onPaired} />
  return <PairElsewhere status={status} defaults={defaults} onPaired={onPaired} />
}

function PairElsewhere({
  status,
  defaults,
  onPaired,
}: {
  status: ConnectionStatus
  defaults: AppState['defaults']
  onPaired: (next: AppState) => void
}) {
  const [address, setAddress] = useState(defaults.address)
  const [code, setCode] = useState('')
  const [name, setName] = useState(defaults.deviceName)
  const [probe, setProbe] = useState<{ cls: string; text: string }>({ cls: '', text: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<'e2e' | 'gateway'>('e2e')
  const [scanning, setScanning] = useState(false)
  const cancelled = useRef(false)
  useEffect(
    () =>
      api.onPairingLink(code => {
        setMode('e2e')
        setPairing(code)
      }),
    [],
  )
  const [pairing, setPairing] = useState('')
  const [inspected, setInspected] = useState<{ cls: string; text: string }>({ cls: '', text: '' })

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
      api.clearPairingLink()
      onPaired(next)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  // Only fills the code in: who the agent is shows before anything connects.
  const scanCode = async () => {
    setError('')
    cancelled.current = false
    document.body.classList.add('scanning')
    setScanning(true)
    try {
      setPairing((await api.scanner!.scan()).trim())
    } catch (e) {
      if (!cancelled.current) setError(cleanError(e))
    } finally {
      document.body.classList.remove('scanning')
      setScanning(false)
    }
  }
  const stopScanning = () => {
    cancelled.current = true
    document.body.classList.remove('scanning')
    setScanning(false)
    void api.scanner?.cancel().catch(() => {})
  }

  if (scanning)
    return (
      <div className="scan-overlay">
        <div className="scan-frame" />
        <p>对准电脑上的二维码</p>
        <button type="button" className="ghost" onClick={stopScanning}>
          取消
        </button>
      </div>
    )

  return (
    <section className="welcome">
      <div className="welcome-inner">
        <Logo className="empty-logo" />
        <h1>欢迎使用 Circle</h1>
        <p className="muted">连上你的 Circle 服务器，就能和自己的 agent 对话。</p>
        {status.phase === 'needs-attention' && <div className="attention">{status.detail ?? '需要重新配对。'}</div>}

        <div className="choice-row">
          <button className={`choice${mode === 'e2e' ? ' selected' : ''}`} type="button" onClick={() => setMode('e2e')}>
            <span className="choice-title">{api.scanner ? '扫码连接' : '配对码'}</span>
            <span className="choice-sub">{api.scanner ? '扫 agent 那台电脑上的二维码' : '连接别的机器上的 agent'}</span>
          </button>
          <button className={`choice${mode === 'gateway' ? ' selected' : ''}`} type="button" onClick={() => setMode('gateway')}>
            <span className="choice-title">自己部署的 Circle</span>
            <span className="choice-sub">docker compose 起的服务器，用设置码</span>
          </button>
        </div>

        {mode === 'e2e' ? (
          <form className="setup" autoComplete="off" onSubmit={submit}>
            {api.scanner && !pairing && (
              <button type="button" className="primary wide" disabled={busy} onClick={() => void scanCode()}>
                扫描二维码
              </button>
            )}
            <label>
              {api.scanner && !pairing ? '或者粘贴配对码' : '配对码'}
              <input name="pairing" required spellCheck={false} placeholder="circle://pair?v=1&g=…" value={pairing} onChange={e => setPairing(e.target.value)} />
              <span className={`field-hint ${inspected.cls}`}>
                {inspected.text || (
                  <>
                    在已经连上的设备上打开 设置 → 通用 → 添加设备；docker 部署的看 <code>docker compose -f compose.e2e.yaml logs agent</code>。配对码只能用一次。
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
