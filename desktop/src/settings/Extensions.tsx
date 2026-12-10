// Plugins and connectors the user installs themself, from npm, a GitHub repository or a folder on
// the agent's computer (the "+" in the 插件 and 连接器 panes). The agent keeps them outside its
// profile and loads them at its next restart, which the server asks for once the agent is idle.
// Each can be turned off or removed here; how one is set up after that is up to the package.
import { useCallback, useEffect, useState } from 'react'
import { api, ask, cleanError, type ExtensionInfo, type ExtensionKind, type ExtensionSource } from '../bridge'
import { timeOf } from '../format'
import { useToast } from '../toasts'
import { Switch } from './Plugins'

const SOURCES: Array<{ id: ExtensionSource; label: string; placeholder: string; hint: string }> = [
  { id: 'npm', label: 'npm', placeholder: '@scope/dsh-plugin 或 name@1.2.0', hint: '从 npm 安装，可以带版本或 dist-tag。' },
  { id: 'github', label: 'GitHub', placeholder: 'owner/repo 或 owner/repo#v1.0', hint: '下载仓库（默认分支，或 # 后面的分支、标签）。' },
  { id: 'local', label: '本地文件夹', placeholder: '/Users/me/my-plugin', hint: 'agent 所在电脑上的文件夹，写绝对路径；会复制一份过去，之后改原文件夹要重新安装。' },
]

const NOUN: Record<ExtensionKind, string> = { plugin: '插件', connector: '连接器' }

export function Extensions({ kind, active, installing, onInstallClose }: { kind: ExtensionKind; active: boolean; installing: boolean; onInstallClose: () => void }) {
  const toast = useToast()
  const [list, setList] = useState<ExtensionInfo[] | null>(null)
  const [state, setState] = useState<'ok' | 'offline' | 'unsupported' | 'old'>('ok')

  const load = useCallback(async () => {
    try {
      const answer = await api.extensions()
      setList(answer.extensions)
      setState(!answer.agent.connected ? 'offline' : !answer.agent.supported ? 'unsupported' : 'ok')
    } catch (error) {
      // A server from before installs answers 404.
      setState((error as Error & { status?: number }).status === 404 ? 'old' : 'offline')
      setList([])
    }
  }, [])
  useEffect(() => {
    if (active) void load()
  }, [active, load])

  const mine = (list ?? []).filter(x => x.kind === kind)

  const toggle = async (x: ExtensionInfo, enabled: boolean) => {
    try {
      const updated = await api.setExtensionEnabled(x.id, enabled)
      setList(current => (current ?? []).map(y => (y.id === x.id ? updated : y)))
      toast('info', enabled ? `${x.name} 已打开，agent 空闲时重启加载` : `${x.name} 已关闭，agent 空闲时重启后生效`)
    } catch (error) {
      toast('error', cleanError(error))
    }
  }
  const remove = async (x: ExtensionInfo) => {
    if (!(await ask(`删除${NOUN[kind]}「${x.name}」？agent 会在空闲时重启，之后就没有它了。`))) return
    try {
      await api.removeExtension(x.id)
      toast('info', `已删除 ${x.name}`)
    } catch (error) {
      toast('error', cleanError(error))
    }
    await load()
  }

  return (
    <>
      {installing && (
        <InstallForm
          kind={kind}
          blocked={state === 'old' ? '这个服务器还不支持安装，请先更新 circle-gateway。' : state === 'unsupported' ? 'agent 的版本较旧，还不能安装，请先更新。' : state === 'offline' ? 'agent 现在不在线，它连上后才能安装。' : undefined}
          onClose={onInstallClose}
          onInstalled={async x => {
            toast('info', `已安装 ${x.name}${x.version ? ` ${x.version}` : ''}，agent 会在空闲时重启加载它`)
            onInstallClose()
            await load()
          }}
        />
      )}
      {mine.length > 0 && (
        <>
          <h4 className="conn-section">你装的{NOUN[kind]}</h4>
          <ul className="conn-list">
            {mine.map(x => (
              <li key={x.id} className="conn-row">
                <span className="conn-icon ext-icon" aria-hidden="true">
                  {x.source === 'github' ? 'GH' : x.source === 'npm' ? 'npm' : '📁'}
                </span>
                <div className="conn-main">
                  <div className="conn-info">
                    <div className="conn-name">{x.name}</div>
                    {x.description && <div className="conn-desc">{x.description}</div>}
                    <div className="conn-meta">
                      {[x.packageName + (x.version ? `@${x.version}` : ''), SOURCES.find(s => s.id === x.source)?.label, `装于 ${timeOf(x.installedAt)}`].filter(Boolean).join(' · ')}
                    </div>
                    {x.error && <div className="conn-meta warn">上次没能加载：{x.error}</div>}
                  </div>
                  <div className="conn-actions">
                    <Switch label={x.name} on={x.enabled} onChange={on => toggle(x, on)} />
                    <button type="button" className="link danger" onClick={() => remove(x)}>
                      删除
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}

function InstallForm({ kind, blocked, onClose, onInstalled }: { kind: ExtensionKind; blocked?: string; onClose: () => void; onInstalled: (x: ExtensionInfo) => Promise<void> }) {
  const toast = useToast()
  const [source, setSource] = useState<ExtensionSource>('npm')
  const [spec, setSpec] = useState('')
  const [busy, setBusy] = useState(false)
  const info = SOURCES.find(s => s.id === source)!

  const submit = async () => {
    if (!spec.trim() || busy) return
    setBusy(true)
    try {
      await onInstalled(await api.installExtension({ kind, source, spec: spec.trim() }))
      setSpec('')
    } catch (error) {
      toast('error', cleanError(error))
    }
    setBusy(false)
  }

  return (
    <div className="install-box">
      <div className="install-title">添加{NOUN[kind]}</div>
      {blocked ? (
        <p className="conn-empty">{blocked}</p>
      ) : (
        <form
          onSubmit={event => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="segmented" role="radiogroup" aria-label="来源">
            {SOURCES.map(s => (
              <button key={s.id} type="button" role="radio" aria-checked={source === s.id} className={source === s.id ? 'selected' : undefined} onClick={() => setSource(s.id)}>
                {s.label}
              </button>
            ))}
          </div>
          <div className="token-form">
            <input className="inline-input" autoFocus spellCheck={false} autoComplete="off" placeholder={info.placeholder} aria-label="要安装的包" value={spec} onChange={e => setSpec(e.target.value)} />
            <button type="submit" className="primary small" disabled={busy || !spec.trim()}>
              {busy ? '安装中…' : '安装'}
            </button>
            <button type="button" className="ghost small" disabled={busy} onClick={onClose}>
              取消
            </button>
          </div>
          <p className="field-hint">{info.hint}</p>
        </form>
      )}
      <p className="muted small conn-note">
        {NOUN[kind]}会在 agent 里运行代码，能用 agent 能用的东西。只装你信任的来源。{kind === 'connector' ? '连接器要的账号或 token，按它自己的说明设置；circulus lab 不提供任何平台的应用。' : ''}
      </p>
    </div>
  )
}
