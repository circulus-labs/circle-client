// Connectors pane: "your connectors" and "can connect" lists, one connector's page with a
// permission per tool, and the browser authorization (polled until the grant shows up).
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, ask, cleanError, type ConnectorInfo, type ConnectorTool, type ToolPolicy } from '../bridge'
import { timeOf } from '../format'
import { ConnectorIcon, MoreIcon, SearchIcon } from '../icons'
import { useToast } from '../toasts'

export interface ConnectorsHead {
  title: string
  back: () => void
}

const PROVIDERS: Record<string, string> = { google: 'Google' }
const POLICY_LABELS: Record<ToolPolicy, string> = { allow: '允许', ask: '先问我', deny: '不允许' }

/** An authorization waiting in the browser. */
interface Connecting {
  id: string
  name: string
  previous: number
  until: number
}

export function Connectors({ active, onHead }: { active: boolean; onHead: (head: ConnectorsHead | null) => void }) {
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
    try {
      const started = await api.connect(c.id)
      setConnecting({ id: c.id, name: c.name, previous: c.connectedAt ?? 0, until: Date.now() + Math.max(started.expiresAt - Date.now(), 60_000) })
    } catch (error) {
      toast('error', cleanError(error))
    }
  }

  const disconnect = async (c: ConnectorInfo) => {
    setMenu(null)
    if (!(await ask(`断开 ${c.name}？服务器会撤销授权，agent 之后就用不了它了。`))) return
    try {
      await api.disconnect(c.id)
      toast('info', `${c.name} 已断开`)
    } catch (error) {
      toast('error', cleanError(error))
    }
    await load()
  }

  const setPolicy = async (c: ConnectorInfo, tool: string, policy: ToolPolicy) => {
    const updated = await api.setToolPolicy(c.id, tool, policy)
    setList(current => (Array.isArray(current) ? current.map(x => (x.id === updated.id ? updated : x)) : current))
  }

  const pendingHint = connecting && (
    <div className="pending-hint">
      <span>已经在浏览器里打开了授权页面。授权完成后这里会自动更新。</span>
      <button type="button" className="ghost small" onClick={() => setConnecting(null)}>
        取消
      </button>
    </div>
  )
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
    body = <Detail c={opened} connecting={connecting} waiting={waiting} pendingHint={pendingHint} onConnect={startConnect} onDisconnect={disconnect} onPolicy={setPolicy} />
  else {
    const q = query.trim().toLowerCase()
    const matches = (c: ConnectorInfo) => !q || `${c.id} ${c.name} ${c.description} ${c.account ?? ''}`.toLowerCase().includes(q)
    const mine = list.filter(c => c.status !== 'disconnected' && matches(c))
    const rest = list.filter(c => c.status === 'disconnected' && matches(c))
    body = (
      <>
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
                              {c.status === 'expired' || c.outdated ? '重新连接' : '换个账号连接'}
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
                    <span className="tag" title="服务器还没配置 Google OAuth 客户端（见 circle-gateway 的 README）">
                      未配置
                    </span>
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
        <p className="muted small conn-note">连接后，授权留在服务器上；agent 用到时才拿一个短期令牌。更多连接器会陆续加入。</p>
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
}: {
  c: ConnectorInfo
  connecting: Connecting | null
  waiting: ReactNode
  pendingHint: ReactNode
  onConnect: (c: ConnectorInfo) => void
  onDisconnect: (c: ConnectorInfo) => void
  onPolicy: (c: ConnectorInfo, tool: string, policy: ToolPolicy) => Promise<void>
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
                <span className="tag warn">授权已失效</span> {c.account ?? ''}
              </>
            ) : c.status === 'connected' ? (
              [c.account, c.connectedAt ? `连接于 ${timeOf(c.connectedAt)}` : ''].filter(Boolean).join(' · ')
            ) : c.available ? (
              '还没连接'
            ) : (
              '服务器还没配置 OAuth 客户端（见 circle-gateway 的 README）'
            )}
          </div>
        </div>
        <div className="conn-actions">
          {connecting?.id === c.id ? (
            waiting
          ) : (
            <>
              {c.available && c.status === 'disconnected' && (
                <button type="button" className="primary small" disabled={busy} onClick={() => onConnect(c)}>
                  连接
                </button>
              )}
              {/* An outdated grant gets its own "重新授权" notice below instead. */}
              {c.available && c.status !== 'disconnected' && !c.outdated && (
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
      <ToolPermissions tools={c.tools ?? []} onPolicy={(tool, policy) => onPolicy(c, tool, policy)} />
      <p className="muted small conn-note">设为「允许」的写入和删除，仍会先经过自动审查，看起来可疑的操作还是会问你。设为「不允许」的功能，agent 看不到。</p>
    </>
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
