// Connectors pane: "your connectors" and "can connect" lists, one connector's page with a
// permission per tool, and the browser authorization (polled until the grant shows up).
// Circle has no shared Google app: before the first connection the user creates their own OAuth
// client in Google Cloud and imports its JSON file here (OAuthSetup walks them through it).
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, ask, cleanError, type ConnectorInfo, type ConnectorTool, type ToolPolicy } from '../bridge'
import { timeOf } from '../format'
import { ConnectorIcon, MoreIcon, SearchIcon } from '../icons'
import { useToast } from '../toasts'
import { Extensions } from './Extensions'
import { Switch } from './Plugins'

export interface ConnectorsHead {
  title: string
  back: () => void
}

const PROVIDERS: Record<string, string> = { google: 'Google', github: 'GitHub', notion: 'Notion', huggingface: 'Hugging Face' }
const POLICY_LABELS: Record<ToolPolicy, string> = { allow: '允许', ask: '先问我', deny: '不允许' }

/** An authorization waiting in the browser. */
interface Connecting {
  id: string
  name: string
  previous: number
  until: number
}

export function Connectors({
  active,
  onHead,
  installing = false,
  onInstallClose = () => {},
}: {
  active: boolean
  onHead: (head: ConnectorsHead | null) => void
  /** The pane head's "+" is open: show the install form. */
  installing?: boolean
  onInstallClose?: () => void
}) {
  const toast = useToast()
  const [list, setList] = useState<ConnectorInfo[] | Error | null>(null)
  const [query, setQuery] = useState('')
  const [detailId, setDetailId] = useState<string | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [connecting, setConnecting] = useState<Connecting | null>(null)

  const load = useCallback(async () => {
    try {
      setList(await api.connectors())
    } catch (error) {
      setList(error instanceof Error ? error : new Error(String(error)))
    }
  }, [])
  useEffect(() => {
    if (active) void load()
  }, [active, load])

  const opened = Array.isArray(list) ? list.find(c => c.id === detailId) : undefined
  useEffect(() => {
    onHead(active && opened ? { title: opened.name, back: () => setDetailId(null) } : null)
  }, [active, opened, onHead])

  // Poll every 2 s until the grant appears or the link expires.
  useEffect(() => {
    if (!connecting) return
    const timer = setTimeout(async () => {
      try {
        const next = await api.connectors()
        setList(next)
        const c = next.find(x => x.id === connecting.id)
        if (c?.status === 'connected' && (c.connectedAt ?? 0) !== connecting.previous) {
          setConnecting(null)
          toast('info', `${c.name} 已连接${c.account ? `（${c.account}）` : ''}`)
          return
        }
      } catch {
        // keep waiting; the server may be restarting
      }
      if (Date.now() > connecting.until) {
        setConnecting(null)
        toast('warning', `${connecting.name} 的授权超时了，需要的话再点一次连接。`)
      } else {
        setConnecting({ ...connecting }) // schedule the next poll
      }
    }, 2000)
    return () => clearTimeout(timer)
  }, [connecting, toast])

  // A click anywhere closes the ⋯ menu.
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setMenu(null)
      }
    }
    window.addEventListener('click', close)
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', escape, true)
    }
  }, [menu])

  const startConnect = async (c: ConnectorInfo) => {
    if (connecting) return
    setMenu(null)
    // A token connector has no browser authorization: its page asks for the token.
    if (c.auth === 'token') {
      setDetailId(c.id)
      return
    }
    try {
      const started = await api.connect(c.id)
      setConnecting({ id: c.id, name: c.name, previous: c.connectedAt ?? 0, until: Date.now() + Math.max(started.expiresAt - Date.now(), 60_000) })
    } catch (error) {
      toast('error', cleanError(error))
    }
  }

  const disconnect = async (c: ConnectorInfo) => {
    setMenu(null)
    const question =
      c.auth === 'token'
        ? `断开 ${c.name}？Circle 会删掉保存的 token，agent 之后就用不了它了。你在 ${c.name} 上建的 token 还在，不用了可以去那里删掉。`
        : `断开 ${c.name}？服务器会撤销授权，agent 之后就用不了它了。`
    if (!(await ask(question))) return
    try {
      await api.disconnect(c.id)
      toast('info', `${c.name} 已断开`)
    } catch (error) {
      toast('error', cleanError(error))
    }
    await load()
  }

  const replace = useCallback((updated: ConnectorInfo) => {
    setList(current => (Array.isArray(current) ? current.map(x => (x.id === updated.id ? updated : x)) : current))
  }, [])

  const setPolicy = async (c: ConnectorInfo, tool: string, policy: ToolPolicy) => {
    replace(await api.setToolPolicy(c.id, tool, policy))
  }

  const removeClient = async (c: ConnectorInfo) => {
    const connected = c.status !== 'disconnected'
    if (!(await ask(`移除导入的 OAuth 客户端？${connected ? `${c.name} 会一起断开。` : ''}之后要重新导入才能连接。`))) return
    try {
      replace(await api.removeOAuthClient(c.id))
      toast('info', '已移除 OAuth 客户端')
    } catch (error) {
      toast('error', cleanError(error))
    }
    await load()
  }

  // The browser lands on http://127.0.0.1:…/v1/oauth/callback. When it runs on another machine
  // than the agent (a phone, a server), that page cannot load: the user pastes its address here.
  const finishByPaste = async (pasted: string) => {
    if (!connecting || !pasted.trim()) return
    try {
      const done = await api.finishConnect(connecting.id, pasted.trim())
      setConnecting(null)
      toast('info', `${done.name} 已连接（${done.account}）`)
    } catch (error) {
      toast('error', cleanError(error))
    }
    await load()
  }

  const pendingHint = connecting && <PendingHint onCancel={() => setConnecting(null)} onPaste={finishByPaste} />
  const waiting = (
    <span className="conn-waiting">
      <span className="mini-spinner" />
      <span>等待授权…</span>
    </span>
  )

  let body: ReactNode
  if (list === null) body = <div className="empty">加载中…</div>
  else if (list instanceof Error) body = <div className="empty">读取失败：{cleanError(list)}</div>
  else if (opened)
    body = (
      <Detail
        c={opened}
        connecting={connecting}
        waiting={waiting}
        pendingHint={pendingHint}
        onConnect={startConnect}
        onDisconnect={disconnect}
        onPolicy={setPolicy}
        onClientImported={replace}
        onRemoveClient={removeClient}
      />
    )
  else {
    const q = query.trim().toLowerCase()
    const matches = (c: ConnectorInfo) => !q || `${c.id} ${c.name} ${c.description} ${c.account ?? ''}`.toLowerCase().includes(q)
    const mine = list.filter(c => c.status !== 'disconnected' && matches(c))
    const rest = list.filter(c => c.status === 'disconnected' && matches(c))
    body = (
      <>
        <Extensions kind="connector" active={active} installing={installing} onInstallClose={onInstallClose} />
        <h4 className="conn-section">你的连接器</h4>
        {mine.length ? (
          <ul className="conn-list">
            {mine.map(c => (
              <Row
                key={c.id}
                c={c}
                onOpen={() => setDetailId(c.id)}
                lines={[
                  c.status === 'expired' ? (
                    <div className="conn-meta" key="m">
                      <span className="tag warn">授权已失效</span> {c.account ?? ''} · 需要重新连接
                    </div>
                  ) : c.outdated ? (
                    <div className="conn-meta" key="m">
                      <span className="tag warn">需要重新授权</span> {c.account ?? ''} · 才能用新功能
                    </div>
                  ) : (
                    <div className="conn-meta" key="m">
                      {[c.account, c.connectedAt ? `连接于 ${timeOf(c.connectedAt)}` : ''].filter(Boolean).join(' · ')}
                    </div>
                  ),
                ]}
                actions={
                  connecting?.id === c.id ? (
                    waiting
                  ) : (
                    <span className="menu-anchor">
                      <button
                        type="button"
                        className="icon more"
                        aria-label={`${c.name} 的更多操作`}
                        aria-haspopup="menu"
                        onClick={event => {
                          event.stopPropagation()
                          setMenu(menu === c.id ? null : c.id)
                        }}
                      >
                        <MoreIcon />
                      </button>
                      {menu === c.id && (
                        <div className="menu" role="menu" onClick={event => event.stopPropagation()}>
                          <button type="button" role="menuitem" autoFocus onClick={() => (setMenu(null), setDetailId(c.id))}>
                            权限和设置
                          </button>
                          {c.available && (
                            <button type="button" role="menuitem" onClick={() => startConnect(c)}>
                              {c.auth === 'token' ? '换一个 token' : c.status === 'expired' || c.outdated ? '重新连接' : '换个账号连接'}
                            </button>
                          )}
                          <button type="button" role="menuitem" className="danger" onClick={() => disconnect(c)}>
                            断开
                          </button>
                        </div>
                      )}
                    </span>
                  )
                }
              />
            ))}
          </ul>
        ) : (
          <p className="conn-empty">{q ? '没有匹配的连接器。' : '还没有连接任何服务。'}</p>
        )}
        <h4 className="conn-section">可以连接</h4>
        {rest.length ? (
          <ul className="conn-list conn-grid">
            {rest.map(c => (
              <Row
                key={c.id}
                c={c}
                onOpen={() => setDetailId(c.id)}
                lines={[
                  <div className="conn-desc" key="d">
                    {c.description}
                  </div>,
                  <div className="conn-meta" key="m">
                    {['连接器', PROVIDERS[c.provider] ?? c.provider].join(' · ')}
                  </div>,
                ]}
                actions={
                  connecting?.id === c.id ? (
                    waiting
                  ) : !c.available ? (
                    <button type="button" className="link" onClick={() => setDetailId(c.id)}>
                      设置
                    </button>
                  ) : (
                    <button type="button" className="link" disabled={Boolean(connecting)} onClick={() => startConnect(c)}>
                      连接
                    </button>
                  )
                }
              />
            ))}
          </ul>
        ) : (
          <p className="conn-empty">{q ? '没有匹配的连接器。' : '能连的都连上了。'}</p>
        )}
        {pendingHint}
        <p className="muted small conn-note">连接后，授权留在服务器上；agent 用到时才拿一个短期令牌。右上角的 + 可以从 npm、GitHub 或本地文件夹添加别的连接器。</p>
      </>
    )
  }

  return (
    <section className="pane" hidden={!active}>
      {!opened && (
        <label className="search">
          <SearchIcon />
          <input type="search" placeholder="搜索" autoComplete="off" aria-label="搜索连接器" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
      )}
      <div>{body}</div>
    </section>
  )
}

/** A row: icon, then name / lines, then actions on the right. Clicking it opens the connector's page. */
function Row({ c, lines, actions, onOpen }: { c: ConnectorInfo; lines: ReactNode[]; actions: ReactNode; onOpen: () => void }) {
  return (
    <li
      className="conn-row clickable"
      onClick={event => {
        if ((event.target as HTMLElement).closest('.conn-actions')) return
        onOpen()
      }}
    >
      <ConnectorIcon id={c.id} />
      <div className="conn-main">
        <div className="conn-info">
          <button type="button" className="conn-name" aria-label={`${c.name}：权限和设置`}>
            {c.name}
          </button>
          {lines}
        </div>
        <div className="conn-actions">{actions}</div>
      </div>
    </li>
  )
}

/** One connector's page: account, then every tool with its permission, reads first. */
function Detail({
  c,
  connecting,
  waiting,
  pendingHint,
  onConnect,
  onDisconnect,
  onPolicy,
  onClientImported,
  onRemoveClient,
}: {
  c: ConnectorInfo
  connecting: Connecting | null
  waiting: ReactNode
  pendingHint: ReactNode
  onConnect: (c: ConnectorInfo) => void
  onDisconnect: (c: ConnectorInfo) => void
  onPolicy: (c: ConnectorInfo, tool: string, policy: ToolPolicy) => Promise<void>
  onClientImported: (c: ConnectorInfo) => void
  onRemoveClient: (c: ConnectorInfo) => void
}) {
  const busy = Boolean(connecting)
  return (
    <>
      <div className="conn-head">
        <ConnectorIcon id={c.id} />
        <div className="conn-info">
          <div className="conn-name">{c.name}</div>
          <div className="conn-desc">{c.description}</div>
          <div className="conn-meta">
            {c.status === 'expired' ? (
              <>
                <span className="tag warn">{c.auth === 'token' ? 'token 失效了' : '授权已失效'}</span> {c.account ?? ''}
              </>
            ) : c.status === 'connected' ? (
              [c.account, c.connectedAt ? `连接于 ${timeOf(c.connectedAt)}` : ''].filter(Boolean).join(' · ')
            ) : c.available ? (
              '还没连接'
            ) : (
              '要先在 Google Cloud 建一个你自己的 OAuth 客户端，按下面的步骤来'
            )}
          </div>
        </div>
        <div className="conn-actions">
          {connecting?.id === c.id ? (
            waiting
          ) : (
            <>
              {c.available && c.status === 'disconnected' && c.auth !== 'token' && (
                <button type="button" className="primary small" disabled={busy} onClick={() => onConnect(c)}>
                  连接
                </button>
              )}
              {/* An outdated grant gets its own "重新授权" notice below instead. */}
              {c.available && c.status !== 'disconnected' && !c.outdated && c.auth !== 'token' && (
                <button type="button" className="ghost small" disabled={busy} onClick={() => onConnect(c)}>
                  重新连接
                </button>
              )}
              {c.status !== 'disconnected' && (
                <button type="button" className="ghost small danger" disabled={busy} onClick={() => onDisconnect(c)}>
                  断开
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {c.outdated && connecting?.id !== c.id && (
        <div className="conn-notice">
          <span>{c.name} 加了新功能（比如写草稿、整理和删除邮件），需要重新授权一次才能用。没授权的功能 agent 暂时看不到。</span>
          <button type="button" className="primary small" disabled={busy} onClick={() => onConnect(c)}>
            重新授权
          </button>
        </div>
      )}
      {pendingHint}
      {c.auth === 'token' && <TokenSetup c={c} onConnected={onClientImported} />}
      {!c.available && <OAuthSetup c={c} onImported={onClientImported} />}
      {c.oauthClient && (
        <div className="oauth-client-line">
          <span>
            OAuth 客户端：{c.oauthClient.projectId ?? c.oauthClient.clientId}
            {c.oauthClient.source === 'imported' ? '（你导入的）' : '（服务器提供）'}
          </span>
          {c.oauthClient.source === 'imported' && (
            <span className="oauth-client-actions">
              <ImportButton c={c} label="更换" className="link" disabled={busy} onImported={onClientImported} />
              <button type="button" className="link danger" disabled={busy} onClick={() => onRemoveClient(c)}>
                移除
              </button>
            </span>
          )}
        </div>
      )}
      {c.watch && c.status === 'connected' && <WatchSettings c={c} onChanged={onClientImported} />}
      <ToolPermissions tools={c.tools ?? []} onPolicy={(tool, policy) => onPolicy(c, tool, policy)} />
      <p className="muted small conn-note">设为「允许」的写入和删除，仍会先经过自动审查，看起来可疑的操作还是会问你。设为「不允许」的功能，agent 看不到。</p>
    </>
  )
}

/**
 * A token connector (GitHub, Notion, Hugging Face): the user makes a personal token at the
 * service, following the steps, and pastes it here. Circle registers no app there. The token goes
 * to the server, which checks it and keeps it sealed; this device does not keep it.
 */
function TokenSetup({ c, onConnected }: { c: ConnectorInfo; onConnected: (c: ConnectorInfo) => void }) {
  const toast = useToast()
  const [open, setOpen] = useState(c.status === 'disconnected')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => setOpen(c.status === 'disconnected'), [c.status])

  const submit = async () => {
    if (!token.trim()) return
    setBusy(true)
    try {
      const updated = await api.setConnectorToken(c.id, token.trim())
      setToken('')
      onConnected(updated)
      toast('info', `${c.name} 已连接${updated.account ? `（${updated.account}）` : ''}`)
    } catch (error) {
      toast('error', cleanError(error))
    }
    setBusy(false)
  }

  if (!open)
    return (
      <div className="oauth-client-line">
        <span>用的是你自己建的 token{c.status === 'expired' ? '，它已经失效了' : ''}。</span>
        <button type="button" className="link" onClick={() => setOpen(true)}>
          换一个
        </button>
      </div>
    )
  return (
    <div className="token-setup">
      {c.tokenHelp && (
        <ol className="oauth-steps">
          {c.tokenHelp.steps.map((step, i) => (
            <li key={i}>
              {i === 0 ? (
                <>
                  {step}（<a href={c.tokenHelp!.url}>打开页面</a>）
                </>
              ) : (
                step
              )}
            </li>
          ))}
        </ol>
      )}
      <form
        className="token-form"
        onSubmit={event => {
          event.preventDefault()
          void submit()
        }}
      >
        <input
          className="inline-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={c.tokenHelp?.placeholder ?? '粘贴 token'}
          aria-label={`${c.name} 的 token`}
          value={token}
          onChange={e => setToken(e.target.value)}
        />
        <button type="submit" className="primary small" disabled={busy || !token.trim()}>
          {busy ? '检查中…' : c.status === 'disconnected' ? '连接' : '更换'}
        </button>
        {c.status !== 'disconnected' && (
          <button type="button" className="ghost small" disabled={busy} onClick={() => (setOpen(false), setToken(''))}>
            取消
          </button>
        )}
      </form>
      <p className="muted small conn-note">Circle 不在 {c.name} 注册任何应用：token 是你自己建的，权限也由你定。它只存在你的 Circle 服务器上（加密），这台设备不保留；断开时 Circle 会删掉它。</p>
    </div>
  )
}

const WATCH_INTERVALS: Array<[number, string]> = [
  [5, '每 5 分钟'],
  [15, '每 15 分钟'],
  [30, '每 30 分钟'],
  [60, '每小时'],
  [180, '每 3 小时'],
]

/** 主动查看新邮件: the switch, how often, and how the last check went. */
function WatchSettings({ c, onChanged }: { c: ConnectorInfo; onChanged: (c: ConnectorInfo) => void }) {
  const toast = useToast()
  const watch = c.watch!
  const save = async (body: { enabled?: boolean; everyMinutes?: number }) => {
    try {
      onChanged(await api.setConnectorWatch(c.id, body))
    } catch (error) {
      toast('error', cleanError(error))
    }
  }
  const intervals = WATCH_INTERVALS.some(([m]) => m === watch.everyMinutes) ? WATCH_INTERVALS : [...WATCH_INTERVALS, [watch.everyMinutes, `每 ${watch.everyMinutes} 分钟`] as [number, string]]
  const status = watch.lastError
    ? `上次查看没成功（${timeOf(watch.lastError.at)}）：${watch.lastError.message}`
    : watch.lastCheckAt
      ? [`上次查看 ${timeOf(watch.lastCheckAt)}`, watch.lastAlertAt ? `上次提醒 ${timeOf(watch.lastAlertAt)}` : ''].filter(Boolean).join(' · ')
      : watch.enabled
        ? '还没查看过，agent 在线后几分钟内开始'
        : ''
  return (
    <div>
      <h4 className="conn-section">主动查看新邮件</h4>
      <ul className="perm-list">
        <li className="perm-row">
          <div className="perm-text">
            <div className="perm-title">有重要的新邮件时告诉我</div>
            <div className="perm-desc">agent 定时看一眼收件箱，没有新邮件时不调用模型；有需要你回复、带截止日期、账单或安全提醒的邮件，就在对话里告诉你，日期会加进目标。</div>
          </div>
          <Switch label="主动查看新邮件" on={watch.enabled} onChange={enabled => save({ enabled })} />
        </li>
        {watch.enabled && (
          <li className="perm-row">
            <div className="perm-text">
              <div className="perm-title">查看频率</div>
              {status && <div className={`perm-desc${watch.lastError ? ' warn-text' : ''}`}>{status}</div>}
            </div>
            <select className="policy" aria-label="查看频率" value={watch.everyMinutes} onChange={event => void save({ everyMinutes: Number(event.target.value) })}>
              {intervals.map(([minutes, label]) => (
                <option key={minutes} value={minutes}>
                  {label}
                </option>
              ))}
            </select>
          </li>
        )}
      </ul>
    </div>
  )
}

const CONSOLE = 'https://console.cloud.google.com'

/** The steps to create one's own Google OAuth client, then a place to import its JSON file. */
function OAuthSetup({ c, onImported }: { c: ConnectorInfo; onImported: (c: ConnectorInfo) => void }) {
  const [dragging, setDragging] = useState(false)
  const importFile = useImport(c, onImported)
  return (
    <div className="oauth-setup">
      <p className="oauth-lead">
        Circle 是开源的，没有统一的 Google 应用：每个人在 Google Cloud 建一个自己的，授权只发给你自己的应用，邮件也只经过你自己的 agent。大约 5 分钟，只需要做一次。
      </p>
      <ol className="oauth-steps">
        <li>
          <div className="step-title">新建一个 Google Cloud 项目</div>
          <div className="step-desc">
            打开 <a href={`${CONSOLE}/projectcreate`}>新建项目</a>，名字随便起（比如 Circle），创建后确认页面顶部选中的是这个项目。已经有项目也可以直接用。
          </div>
        </li>
        <li>
          <div className="step-title">启用 Gmail API</div>
          <div className="step-desc">
            打开 <a href={`${CONSOLE}/apis/library/gmail.googleapis.com`}>Gmail API</a>，点「启用」。
          </div>
        </li>
        <li>
          <div className="step-title">设置 OAuth 同意屏幕</div>
          <div className="step-desc">
            打开 <a href={`${CONSOLE}/auth/overview`}>Google Auth Platform</a>，点「开始」：应用名称填 Circle，用户类型选「外部」，其余按提示填你的邮箱。然后在{' '}
            <a href={`${CONSOLE}/auth/audience`}>目标对象</a> 的「测试用户」里加上你要连接的 Gmail 地址。
          </div>
        </li>
        <li>
          <div className="step-title">创建 OAuth 客户端</div>
          <div className="step-desc">
            打开 <a href={`${CONSOLE}/auth/clients/create`}>创建客户端</a>，应用类型选<strong>「桌面应用」</strong>，名称随意。创建后在弹窗里点<strong>「下载 JSON」</strong>，得到一个 client_secret_….json。这个弹窗关了就不能再下载密钥，没下到就删掉重建一个。
          </div>
        </li>
        <li>
          <div className="step-title">导入下载的文件</div>
          <div
            className={`oauth-drop${dragging ? ' dragging' : ''}`}
            onDragOver={event => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => {
              event.preventDefault()
              setDragging(false)
              const file = event.dataTransfer.files[0]
              if (file) void importFile(file)
            }}
          >
            <span>把 client_secret_….json 拖到这里，或者</span>
            <ImportButton c={c} label="选择文件" className="primary small" onImported={onImported} />
          </div>
        </li>
      </ol>
      <p className="muted small conn-note">
        文件只存在你自己的 agent 上，不会上传到别处。应用停在「测试」状态时，Google 每 7 天会让授权失效一次，到时在这里点「重新连接」就行；想免掉这一步，要把应用发布并通过 Google 的审核。
      </p>
    </div>
  )
}

/** Reads a dropped or picked client_secret_….json and sends it to the agent. */
function useImport(c: ConnectorInfo, onImported: (c: ConnectorInfo) => void) {
  const toast = useToast()
  return useCallback(
    async (file: File) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(await file.text())
      } catch {
        toast('error', `${file.name} 不是 JSON 文件。要导入的是 Google Cloud 下载的 client_secret_….json。`)
        return
      }
      try {
        const updated = await api.importOAuthClient(c.id, parsed as Record<string, unknown>)
        onImported(updated)
        toast('info', updated.status === 'disconnected' ? `已导入，现在可以连接 ${c.name} 了` : '已更换 OAuth 客户端')
      } catch (error) {
        toast('error', cleanError(error))
      }
    },
    [c.id, c.name, onImported, toast],
  )
}

function ImportButton({ c, label, className, disabled = false, onImported }: { c: ConnectorInfo; label: string; className: string; disabled?: boolean; onImported: (c: ConnectorInfo) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const importFile = useImport(c, onImported)
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void importFile(file)
        }}
      />
      <button type="button" className={className} disabled={disabled} onClick={() => input.current?.click()}>
        {label}
      </button>
    </>
  )
}

/** Waiting for the browser; if it ends on a page that cannot load, its address can be pasted. */
function PendingHint({ onCancel, onPaste }: { onCancel: () => void; onPaste: (url: string) => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [sending, setSending] = useState(false)
  return (
    <div className="pending-hint">
      <div className="pending-row">
        <span>已经在浏览器里打开了授权页面。授权完成后这里会自动更新。</span>
        <button type="button" className="ghost small" onClick={onCancel}>
          取消
        </button>
      </div>
      {!open ? (
        <button type="button" className="link small" onClick={() => setOpen(true)}>
          授权后浏览器显示「无法访问此网站」？
        </button>
      ) : (
        <form
          className="pending-paste"
          onSubmit={async event => {
            event.preventDefault()
            setSending(true)
            await onPaste(value)
            setSending(false)
          }}
        >
          <span className="muted small">浏览器和 agent 不在同一台机器上时会这样。把那个页面地址栏里的完整地址（http://127.0.0.1 开头）粘贴到这里：</span>
          <div className="pending-paste-row">
            <input type="url" placeholder="http://127.0.0.1:…/v1/oauth/callback?state=…" value={value} onChange={e => setValue(e.target.value)} autoFocus />
            <button type="submit" className="primary small" disabled={sending || !value.trim()}>
              完成连接
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

/**
 * Every tool with its permission, reads first, then writes and deletes. Shared with the plugins
 * pane: connectors and plugins describe their tools the same way.
 */
export function ToolPermissions({ tools, disabled = false, onPolicy }: { tools: ConnectorTool[]; disabled?: boolean; onPolicy: (tool: string, policy: ToolPolicy) => Promise<void> }) {
  return (
    <>
      {(
        [
          ['读取权限', (access: string) => access === 'read'],
          ['写入和删除权限', (access: string) => access !== 'read'],
        ] as const
      ).map(([title, pick]) => {
        const picked = tools.filter(t => pick(t.access))
        if (!picked.length) return null
        return (
          <div key={title}>
            <h4 className="conn-section">{title}</h4>
            <ul className="perm-list">
              {picked.map(tool => (
                <PolicyRow key={tool.name} tool={tool} disabled={disabled} onPolicy={onPolicy} />
              ))}
            </ul>
          </div>
        )
      })}
    </>
  )
}

function PolicyRow({ tool, disabled, onPolicy }: { tool: ConnectorTool; disabled: boolean; onPolicy: (tool: string, policy: ToolPolicy) => Promise<void> }) {
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const select = useRef<HTMLSelectElement>(null)
  return (
    <li className="perm-row">
      <div className="perm-text">
        <div className="perm-title">{tool.title}</div>
        <div className="perm-desc">{tool.description}</div>
      </div>
      <select
        ref={select}
        className="policy"
        aria-label={`${tool.title}：权限`}
        value={tool.policy}
        disabled={saving || disabled}
        onChange={async event => {
          setSaving(true)
          try {
            await onPolicy(tool.name, event.target.value as ToolPolicy)
          } catch (error) {
            toast('error', cleanError(error))
          } finally {
            setSaving(false)
            select.current?.focus()
          }
        }}
      >
        {(Object.keys(POLICY_LABELS) as ToolPolicy[]).map(value => (
          <option key={value} value={value}>
            {POLICY_LABELS[value]}
          </option>
        ))}
      </select>
    </li>
  )
}
