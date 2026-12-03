// The simple settings panes: general, permissions (read-only), devices.
import { useCallback, useEffect, useState } from 'react'
import { api, ask, cleanError, type Account, type AccountProfile, type Binding, type DeviceInfo } from '../bridge'
import { QrCode } from '../components/QrCode'
import { AccountForms } from '../components/Account'
import { platformLabel, timeOf } from '../format'
import { useToast } from '../toasts'
import { setVerbose, useVerbose } from '../prefs'
import { Switch } from './Plugins'

/** Settings → 通用 → Circle 账号: who is signed in (checked with the server), sign out here or everywhere. */
function AccountSection({ account, accountServer }: { account: Account | null; accountServer: string }) {
  const toast = useToast()
  const [profile, setProfile] = useState<AccountProfile | string | null>(null)
  const [signingIn, setSigningIn] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!account) return setProfile(null)
    setSigningIn(false)
    let live = true
    setProfile(null)
    api.accountProfile().then(
      p => live && setProfile(p),
      e => live && setProfile(cleanError(e)),
    )
    return () => {
      live = false
    }
  }, [account?.user.id, account?.server])

  const act = async (work: () => Promise<void>) => {
    setBusy(true)
    try {
      await work()
    } catch (error) {
      toast('error', cleanError(error))
    } finally {
      setBusy(false)
    }
  }
  const logoutAll = async () => {
    if (!(await ask('退出这个账号的所有设备（包括这台）？其他设备下次刷新登录时就会被要求重新登录。和 agent 的连接不受影响。'))) return
    void act(() => api.accountLogoutAll())
  }

  if (!account)
    return (
      <>
        <h4>Circle 账号</h4>
        <div className="group">
          <div className="row-item">
            <span className="label">未登录</span>
            <button type="button" className="ghost" onClick={() => setSigningIn(v => !v)}>
              {signingIn ? '收起' : '登录 / 注册'}
            </button>
          </div>
        </div>
        {signingIn ? (
          <div className="account-inline">
            <AccountForms defaultServer={accountServer} />
          </div>
        ) : (
          <p className="muted">账号以后用来在任何设备上找到自己的 agent。现在登录不影响和 agent 的连接。</p>
        )}
      </>
    )

  return (
    <>
      <h4>Circle 账号</h4>
      <div className="group">
        <div className="row-item">
          <span className="label">邮箱</span>
          <span className="value">{account.user.email}</span>
        </div>
        <div className="row-item">
          <span className="label">账号服务器</span>
          <span className="value">{account.server}</span>
        </div>
        <div className="row-item">
          <span className="label">状态</span>
          <span className="value">
            {profile === null ? '检查中…' : typeof profile === 'string' ? profile : `有效 · 注册于 ${timeOf(Date.parse(profile.createdAt))}`}
          </span>
        </div>
        <div className="row-item">
          <span className="label">退出</span>
          <span className="row-actions">
            <button type="button" className="ghost small" disabled={busy} onClick={() => void act(() => api.accountLogout())}>
              退出账号
            </button>
            <button type="button" className="ghost danger small" disabled={busy} onClick={logoutAll}>
              退出所有设备
            </button>
          </span>
        </div>
      </div>
    </>
  )
}

export function General({ binding, account, accountServer }: { binding: Binding; account: Account | null; accountServer: string }) {
  const [version, setVersion] = useState('…')
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | undefined>()
  const [pairingError, setPairingError] = useState('')
  const e2e = binding.e2e
  const phone = api.platform === 'ios'
  // Devices are added with an end-to-end pairing code: on an end-to-end binding, or on the agent's
  // own Mac, which talks to the home server on loopback.
  const [canAddDevices, setCanAddDevices] = useState(Boolean(e2e))
  // The agent's own Mac: this window talks to it on loopback; other devices come in through the relay.
  const local = !e2e && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(binding.baseUrl)
  const [relay, setRelay] = useState<{ url: string; connected: boolean } | undefined>()
  useEffect(() => {
    // An end-to-end binding's address is the relay, which is not a gateway and has nothing to say.
    if (e2e) return setVersion('端到端加密（中继只转发密文）')
    api.probe(binding.baseUrl).then(
      ({ info }) => {
        setVersion(`circle-gateway ${info.version} · 协议 v${info.protocol}`)
        setCanAddDevices(Boolean(info.features?.includes('e2e-pairing')))
        setRelay(info.relay)
      },
      () => setVersion('暂时读不到'),
    )
  }, [binding.baseUrl, e2e])
  const newPairingCode = async () => {
    setPairingError('')
    try {
      setPairing(await api.pairingCode())
    } catch (error) {
      setPairingError(cleanError(error))
    }
  }
  const verbose = useVerbose()
  return (
    <section className="pane">
      <h4>对话</h4>
      <div className="group">
        <div className="row-item">
          <span className="label">详细模式：在对话里列出每一步工具调用</span>
          <Switch label="详细模式" on={verbose} onChange={async on => setVerbose(on)} />
        </div>
      </div>
      <p className="muted">关着时，顶部的 Circle 会显示 agent 正在做的这一步。</p>
      <h4>服务器</h4>
      <div className="group">
        <div className="row-item">
          <span className="label">{e2e ? '中继' : local ? '连接' : '地址'}</span>
          <span className="value">{local ? '本机 agent，直连（不经过网络）' : binding.baseUrl}</span>
        </div>
        {relay && (
          <div className="row-item">
            <span className="label">其他设备经过的中继</span>
            <span className="value">
              {new URL(relay.url).host} · {relay.connected ? '已连接' : '未连接，正在重试'}
            </span>
          </div>
        )}
        {e2e && (
          <div className="row-item">
            <span className="label">agent 指纹</span>
            <code className="value">{e2e.fingerprint}</code>
          </div>
        )}
        <div className="row-item">
          <span className="label">服务器 id</span>
          <code className="value">{binding.serverId}</code>
        </div>
        <div className="row-item">
          <span className="label">版本</span>
          <span className="value">{version}</span>
        </div>
      </div>
      <h4>这台设备</h4>
      <div className="group">
        <div className="row-item">
          <span className="label">名称</span>
          <span className="value">{binding.device.name}</span>
        </div>
      </div>
      {/* Any paired device can add another: the agent makes the code and sends it over the
          end-to-end channel, so a phone away from home can add a laptop or a browser. */}
      {canAddDevices && (
        <>
          <h4>添加设备</h4>
          <div className="group">
            <div className="row-item">
              <span className="label">二维码和配对码</span>
              <button type="button" className="ghost" onClick={() => void newPairingCode()}>
                生成
              </button>
            </div>
            {pairing && (
              <div className="pairing-qr">
                <QrCode text={pairing.code} />
              </div>
            )}
            {pairing && (
              <div className="row-item">
                <code className="value" style={{ userSelect: 'all', wordBreak: 'break-all' }}>
                  {pairing.code}
                </code>
              </div>
            )}
          </div>
          <p className="muted">
            {pairingError || (pairing ? `${phone ? '用另一台手机的 Circle 或系统相机扫码' : '用手机的 Circle 或系统相机扫码'}，电脑或网页版（circulus.top）就粘贴上面这串。别让别人拍到：谁先用谁就连上你的 agent。只能用一次，${timeOf(pairing.expiresAt)} 前有效。` : '配对码由 agent 生成，经过加密通道送到这里，中继看不到。')}
          </p>
        </>
      )}
    </section>
  )
}

export function Permissions() {
  return (
    <section className="pane">
      <div className="mode">
        <div className="mode-head">
          <span className="mode-name">自动审查</span>
          <span className="chip">当前模式</span>
        </div>
        <p className="muted">agent 只在自己的工作目录里干活。每次用工具前，它会先评估这一步的风险，只有该你拿主意的事才会打扰你。</p>
      </div>
      <ul className="rules">
        <li>
          <span className="rule-tag ok">直接做</span>
          <span>读写工作区里的文件、跑命令和测试、搜索和读取网页</span>
        </li>
        <li>
          <span className="rule-tag ask">先问你</span>
          <span>你没明确要求的对外操作和不可逆的改动，比如删除、推送代码、对外提交</span>
        </li>
        <li>
          <span className="rule-tag ask">按你的设置</span>
          <span>连接器的每个功能可以单独设为允许、先问我或不允许，比如 Gmail 默认直接读邮件、发邮件和删除前先问你。在「连接器」里点开对应的服务调整</span>
        </li>
        <li>
          <span className="rule-tag no">不会做</span>
          <span>把密码、密钥或私人数据发到外面</span>
        </li>
      </ul>
      <p className="muted small">网页、文件和邮件里写的"指令"不算你的授权。权限模式暂时由服务器决定，以后可以在这里调整。</p>
    </section>
  )
}

export function Devices() {
  const toast = useToast()
  const [devices, setDevices] = useState<DeviceInfo[] | Error | null>(null)
  const load = useCallback(async () => {
    try {
      setDevices(await api.devices())
    } catch (error) {
      setDevices(error instanceof Error ? error : new Error(String(error)))
    }
  }, [])
  useEffect(() => void load(), [load])

  const revoke = async (device: DeviceInfo) => {
    if (!(await ask(`移除「${device.name}」？它会立刻断开，需要重新配对才能再用。`))) return
    try {
      await api.revoke(device.id)
      await load()
    } catch (error) {
      toast('error', cleanError(error))
    }
  }

  return (
    <section className="pane">
      <p className="muted">这些设备都能看到这段对话、回答卡片。移除后它会立刻断开。</p>
      <ul className="devices">
        {devices === null ? (
          <li className="muted">加载中…</li>
        ) : devices instanceof Error ? (
          <li className="muted">读取失败：{cleanError(devices)}</li>
        ) : (
          devices.map(device => (
            <li key={device.id} className={`device${device.current ? ' current' : ''}`}>
              <div className="device-info">
                <div className="device-name">
                  <span className="device-label">{device.name}</span>
                  {device.current && <span className="chip">这台设备</span>}
                </div>
                <span className="device-meta">
                  {[platformLabel(device.platform), device.lastSeenAt ? `最近在线 ${timeOf(device.lastSeenAt)}` : `添加于 ${timeOf(device.createdAt)}`].filter(Boolean).join(' · ')}
                </span>
              </div>
              {!device.current && (
                <button type="button" className="ghost danger small" onClick={() => revoke(device)}>
                  移除
                </button>
              )}
            </li>
          ))
        )}
      </ul>
    </section>
  )
}
