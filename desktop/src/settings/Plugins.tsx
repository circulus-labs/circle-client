// Plugins pane: the agent's Circle plugins (文献, 目标和定时任务 …). Each can be turned off, and each of its
// tools set to 允许 / 先问我 / 不允许, the same way as a connector's (see Connectors.tsx). The
// list opens one plugin's page, like the connectors pane.
//
// A plugin's page also has its API keys for outside services (文献: OpenAlex, Semantic Scholar),
// handled like a model provider's key on the 模型 page: write-only, stored in the agent's container.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { api, ask, cleanError, type PluginInfo, type PluginKey, type ToolPolicy } from '../bridge'
import { PanelIcons } from '../icons'
import { useToast } from '../toasts'
import { Extensions } from './Extensions'
import { ToolPermissions, type ConnectorsHead } from './Connectors'

/** A plugin that is also a panel uses the panel's icon. */
const ICONS: Record<string, ReactNode> = { papers: PanelIcons.papers, reminders: PanelIcons.reminders, feeds: PanelIcons.feeds }

export function Plugins({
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
  const [list, setList] = useState<PluginInfo[] | Error | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setList(await api.plugins())
    } catch (error) {
      setList(error instanceof Error ? error : new Error(String(error)))
    }
  }, [])
  useEffect(() => {
    if (active) void load()
  }, [active, load])

  const opened = Array.isArray(list) ? list.find(p => p.id === detailId) : undefined
  useEffect(() => {
    onHead(active && opened ? { title: opened.name, back: () => setDetailId(null) } : null)
  }, [active, opened, onHead])

  const replace = (updated: PluginInfo) => setList(current => (Array.isArray(current) ? current.map(p => (p.id === updated.id ? updated : p)) : current))

  const setEnabled = async (p: PluginInfo, enabled: boolean) => {
    try {
      replace(await api.setPluginEnabled(p.id, enabled))
      toast('info', enabled ? `${p.name} 已打开` : `${p.name} 已关闭，agent 暂时用不了它`)
    } catch (error) {
      toast('error', cleanError(error))
    }
  }

  let body: ReactNode
  if (list === null) body = <div className="empty">加载中…</div>
  // core's ApiError carries the HTTP status; a gateway from before plugin settings answers 404.
  else if (list instanceof Error && (list as Error & { status?: number }).status === 404) body = <div className="empty">这个服务器还不支持插件设置，请先更新 circle-gateway。</div>
  else if (list instanceof Error) body = <div className="empty">读取失败：{cleanError(list)}</div>
  else if (opened)
    body = (
      <>
        <div className="conn-head">
          <PluginIcon id={opened.id} />
          <div className="conn-info">
            <div className="conn-name">{opened.name}</div>
            <div className="conn-desc">{opened.description}</div>
            <div className="conn-meta">{opened.enabled ? '已打开' : '已关闭：agent 看不到它的任何功能'}</div>
          </div>
          <div className="conn-actions">
            <Switch label={opened.name} on={opened.enabled} onChange={on => setEnabled(opened, on)} />
          </div>
        </div>
        {opened.keys.length > 0 && <PluginKeys plugin={opened} onChanged={replace} />}
        <ToolPermissions
          tools={opened.tools}
          disabled={!opened.enabled}
          onPolicy={async (tool: string, policy: ToolPolicy) => replace(await api.setPluginToolPolicy(opened.id, tool, policy))}
        />
        <p className="muted small conn-note">
          {opened.enabled ? '设为「允许」的写入和删除，仍会先经过自动审查，看起来可疑的操作还是会问你。设为「不允许」的功能，agent 看不到。' : '打开插件后，这些权限设置照旧生效。'}
        </p>
      </>
    )
  else
    body = (
      <>
        <Extensions kind="plugin" active={active} installing={installing} onInstallClose={onInstallClose} />
        {/* Above: the packages the user added; these are Circle's own. */}
        <ul className="conn-list">
          {list.map(p => (
            <li
              key={p.id}
              className="conn-row clickable"
              onClick={event => {
                if ((event.target as HTMLElement).closest('.conn-actions')) return
                setDetailId(p.id)
              }}
            >
              <PluginIcon id={p.id} />
              <div className="conn-main">
                <div className="conn-info">
                  <button type="button" className="conn-name" aria-label={`${p.name}：权限和设置`}>
                    {p.name}
                  </button>
                  <div className="conn-desc">{p.description}</div>
                  <div className="conn-meta">{summary(p)}</div>
                </div>
                <div className="conn-actions">
                  <Switch label={p.name} on={p.enabled} onChange={on => setEnabled(p, on)} />
                </div>
              </div>
            </li>
          ))}
        </ul>
        <p className="muted small conn-note">插件是 agent 自带的能力，不用连接账号。点开一个插件，可以给它的每个功能单独设权限。右上角的 + 可以从 npm、GitHub 或本地文件夹添加别的插件。</p>
      </>
    )

  return (
    <section className="pane" hidden={!active}>
      <div>{body}</div>
    </section>
  )
}

/** The plugin's keys: set, replace or remove each one. The value never comes back, only the last 4 characters. */
function PluginKeys({ plugin, onChanged }: { plugin: PluginInfo; onChanged: (updated: PluginInfo) => void }) {
  const toast = useToast()
  const [editing, setEditing] = useState<string | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  // The server reports key states only while the agent is online and can tell.
  const known = plugin.keys.every(k => k.status !== undefined)

  const save = async (key: PluginKey) => {
    setBusy(true)
    try {
      onChanged(await api.setPluginKey(plugin.id, key.name, value))
      setEditing(null)
      setValue('')
      toast('info', '已保存。key 只存在 agent 那里，中继和这台设备都不保留；下次搜索就会用上。')
    } catch (error) {
      toast('error', cleanError(error))
    }
    setBusy(false)
  }

  const remove = async (key: PluginKey) => {
    if (!(await ask(`删除 ${key.title} 的 key？`))) return
    try {
      const updated = await api.deletePluginKey(plugin.id, key.name)
      onChanged(updated)
      const after = updated.keys.find(k => k.name === key.name)?.status
      toast('info', after?.configured ? `已删除。agent 的部署环境里还有一个 ${key.name}，现在用的是那个。` : '已删除')
    } catch (error) {
      toast('error', cleanError(error))
    }
  }

  return (
    <>
      <h4 className="conn-section">API key</h4>
      <ul className="perm-list">
        {plugin.keys.map(key => {
          const status = key.status
          return (
            <li key={key.name} className="perm-row key-row">
              <div className="perm-text">
                <div className="perm-title">{key.title}</div>
                <div className="perm-desc">{key.description}</div>
                <div className="perm-desc">
                  <code>{key.name}</code>
                  {status === undefined ? '' : status.configured ? ` · 已设置${status.hint ? ` ${status.hint}` : ''}${status.source === 'env' ? '（来自部署环境）' : ''}` : ' · 未设置'}
                  {key.url && !status?.configured && (
                    <>
                      {' · '}
                      <a href={key.url}>去申请</a>
                    </>
                  )}
                </div>
                {editing === key.name && (
                  <form
                    className="key-edit"
                    onSubmit={e => {
                      e.preventDefault()
                      if (value.trim()) void save(key)
                    }}
                  >
                    <input type="password" autoComplete="off" spellCheck={false} autoFocus value={value} onChange={e => setValue(e.target.value)} placeholder="粘贴 key" aria-label={`${key.title} key`} />
                    <button type="submit" className="primary small" disabled={busy || !value.trim()}>
                      保存
                    </button>
                    <button type="button" className="ghost small" onClick={() => (setEditing(null), setValue(''))}>
                      取消
                    </button>
                  </form>
                )}
              </div>
              {editing !== key.name && (
                <div className="key-actions">
                  <button type="button" className="ghost small" disabled={!known} onClick={() => (setEditing(key.name), setValue(''))}>
                    {status?.configured ? '更换' : '设置'}
                  </button>
                  {status?.source === 'store' && (
                    <button type="button" className="ghost small danger" onClick={() => remove(key)}>
                      删除
                    </button>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {!known && <p className="conn-empty">agent 在线时才能看到和设置 key。</p>}
    </>
  )
}

/** "7 个功能 · 1 个先问我": what the list row says about a plugin's settings. */
function summary(p: PluginInfo): string {
  if (!p.enabled) return '已关闭'
  const ask = p.tools.filter(t => t.policy === 'ask').length
  const deny = p.tools.filter(t => t.policy === 'deny').length
  return [`${p.tools.length} 个功能`, ask ? `${ask} 个先问我` : '', deny ? `${deny} 个不允许` : ''].filter(Boolean).join(' · ')
}

function PluginIcon({ id }: { id: string }) {
  return <span className="conn-icon plugin-icon">{ICONS[id] ?? PanelIcons.chat}</span>
}

/** An on/off switch (a checkbox styled as one, so keyboards and screen readers get a real control). */
export function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => Promise<void> }) {
  const [saving, setSaving] = useState(false)
  return (
    <label className="switch" title={on ? '关闭' : '打开'}>
      <input
        type="checkbox"
        role="switch"
        aria-label={`${label}：${on ? '已打开' : '已关闭'}`}
        checked={on}
        disabled={saving}
        onChange={async event => {
          setSaving(true)
          try {
            await onChange(event.target.checked)
          } finally {
            setSaving(false)
          }
        }}
      />
      <span className="switch-track" aria-hidden="true" />
    </label>
  )
}
