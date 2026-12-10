// Settings dialog: a left nav and one pane at a time. Phones (iOS): a sheet that opens on a list of
// the sections, each one a page of its own with a way back, the way iOS's own settings work.
import { useEffect, useRef, useState } from 'react'
import { api, ask, type Account, type Binding, type Feature } from '../bridge'
import { CloseIcon, BackIcon, ChevronIcon, NavIcons, PlusIcon } from '../icons'
import { Connectors, type ConnectorsHead } from './Connectors'
import { Browser } from './Browser'
import { Context } from './Context'
import { Models } from './Models'
import { Notifications } from './Notifications'
import { Plugins } from './Plugins'
import { Devices, General, Permissions } from './panes'
import { Secrets, type PaneHead } from './Secrets'

export type Pane = 'general' | 'models' | 'context' | 'connectors' | 'plugins' | 'secrets' | 'browser' | 'notifications' | 'permissions' | 'devices'
/** `shell`: only where the shell has it (the web app's Web Push). */
const PANES: Array<{ id: Pane; title: string; feature?: Feature; shell?: 'push' }> = [
  { id: 'general', title: '通用' },
  { id: 'models', title: '模型' },
  { id: 'context', title: '上下文' },
  { id: 'connectors', title: '连接器' },
  { id: 'plugins', title: '插件' },
  { id: 'secrets', title: '密钥', feature: 'secrets' },
  { id: 'browser', title: '浏览器', feature: 'browser-link' },
  // The web app; the desktop and iOS apps notify through the system on their own.
  { id: 'notifications', title: '通知', shell: 'push' },
  { id: 'permissions', title: '权限' },
  { id: 'devices', title: '设备' },
]

export function Settings({
  open,
  binding,
  features,
  account,
  accountServer,
  onClose,
  onSignOut,
  initialPane,
}: {
  open: boolean
  binding: Binding
  features: readonly Feature[]
  account: Account | null
  accountServer: string
  onClose: () => void
  onSignOut: () => void
  /** Open on this pane (the composer's /context); otherwise where the user left it. */
  initialPane?: Pane
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const list = api.platform === 'ios'
  // On the list (phones), no section is open.
  const [pane, setPane] = useState<Pane | null>(list ? null : 'general')
  useEffect(() => {
    if (open && initialPane) setPane(initialPane)
  }, [open, initialPane])
  // The connectors and plugins panes can open one item's page; each reports its title and a way back.
  const [head, setHead] = useState<ConnectorsHead | null>(null)
  const [pluginHead, setPluginHead] = useState<ConnectorsHead | null>(null)
  /** The "+" in the 插件 or 连接器 pane: which kind of package is being added. */
  const [installing, setInstalling] = useState<'plugin' | 'connector' | null>(null)
  // So can the 密钥 pane, for one login's page and the add / edit form.
  const [secretsHead, setSecretsHead] = useState<PaneHead | null>(null)

  useEffect(() => {
    const dialog = ref.current!
    if (open && !dialog.open) {
      if (list) setPane(null)
      dialog.showModal()
      // showModal focuses the first nav item and Chromium draws its focus ring; start on the dialog instead.
      dialog.focus()
    } else if (!open && dialog.open) dialog.close()
  }, [open, list])

  // The Mac app with its own agent: this window and that agent belong together, so there is no
  // signing this device out (other devices are removed under 设置 → 通用 → 设备).
  const canSignOut = !api.hasLocalAgent
  const signOut = async () => {
    if (!(await ask('退出这台设备？agent 会忘掉它，本机的对话缓存也会清掉。agent 里的对话不受影响。'))) return
    onSignOut()
  }

  const sub = pane === 'connectors' ? head : pane === 'plugins' ? pluginHead : pane === 'secrets' ? secretsHead : null
  const installKind = pane === 'plugins' ? 'plugin' : pane === 'connectors' ? 'connector' : null
  const canInstall = installKind !== null && !sub && features.includes('extensions')
  const shownPanes = PANES.filter(p => (!p.feature || features.includes(p.feature)) && (!p.shell || api[p.shell]))
  // The way back: out of an item's page, else (phones) to the list.
  const back = sub ? sub.back : list && pane ? () => setPane(null) : null
  return (
    <dialog ref={ref} className="settings" data-list={list || undefined} aria-labelledby="settings-title" tabIndex={-1} onClose={onClose}>
      {!list && (
        <nav className="settings-nav" aria-label="设置分类">
          <h2 id="settings-title">设置</h2>
          {shownPanes.map(p => (
            <button key={p.id} type="button" className="nav-item" aria-current={pane === p.id ? 'page' : undefined} onClick={() => setPane(p.id)}>
              {NavIcons[p.id]}
              <span>{p.title}</span>
            </button>
          ))}
          <span className="spacer" />
          {canSignOut && (
            <button type="button" className="nav-item danger" onClick={signOut}>
              {NavIcons.signOut}
              <span>退出</span>
            </button>
          )}
        </nav>
      )}

      <div className="settings-main">
        <header className="pane-head">
          <div className="pane-title">
            {back && (
              <button type="button" className="icon back" aria-label={sub ? (pane === 'plugins' ? '返回插件列表' : pane === 'connectors' ? '返回连接器列表' : '返回') : '返回设置'} title="返回" onClick={back}>
                <BackIcon />
              </button>
            )}
            {pane === null ? <h3 id="settings-title">设置</h3> : <h3>{sub ? sub.title : PANES.find(p => p.id === pane)!.title}</h3>}
          </div>
          <div className="pane-head-actions">
            {canInstall && (
              <button
                type="button"
                className="icon close"
                aria-label={installKind === 'plugin' ? '添加插件' : '添加连接器'}
                title={installKind === 'plugin' ? '从 npm、GitHub 或本地文件夹添加插件' : '从 npm、GitHub 或本地文件夹添加连接器'}
                aria-pressed={installing === installKind}
                onClick={() => setInstalling(installing === installKind ? null : installKind)}
              >
                <PlusIcon />
              </button>
            )}
            <button type="button" className="icon close" aria-label="关闭设置" title="关闭" onClick={onClose}>
              <CloseIcon />
            </button>
          </div>
        </header>
        {open && pane === null && (
          <div className="pane settings-list">
            <div className="list-group">
              {shownPanes.map(p => (
                <button key={p.id} type="button" className="list-row" onClick={() => setPane(p.id)}>
                  {NavIcons[p.id]}
                  <span className="list-label">{p.title}</span>
                  <ChevronIcon open={false} />
                </button>
              ))}
            </div>
            {canSignOut && (
              <div className="list-group">
                <button type="button" className="list-row danger" onClick={signOut}>
                  {NavIcons.signOut}
                  <span className="list-label">退出这台设备</span>
                </button>
              </div>
            )}
          </div>
        )}
        {open && pane === 'general' && <General binding={binding} account={account} accountServer={accountServer} />}
        {open && pane === 'models' && <Models active />}
        {open && pane === 'context' && <Context active />}
        {/* Always mounted, so a pending authorization keeps polling while you look elsewhere. */}
        <Connectors active={open && pane === 'connectors'} onHead={setHead} installing={installing === 'connector'} onInstallClose={() => setInstalling(null)} />
        <Plugins active={open && pane === 'plugins'} onHead={setPluginHead} installing={installing === 'plugin'} onInstallClose={() => setInstalling(null)} />
        {open && pane === 'secrets' && <Secrets onHead={setSecretsHead} />}
        {open && pane === 'browser' && <Browser />}
        {open && pane === 'notifications' && <Notifications />}
        {open && pane === 'permissions' && <Permissions />}
        {open && pane === 'devices' && <Devices />}
      </div>
    </dialog>
  )
}
