// Brand, connection status (with a reconnect countdown), settings button; plus the banner
// under it for an offline or unusable agent.
import { useEffect, useState } from 'react'
import type { Binding, ConnectionStatus } from '../bridge'
import { GearIcon, Logo, MenuIcon } from '../icons'

const AGENT_LABELS: Record<string, string> = {
  offline: 'agent 离线',
  starting: 'agent 启动中…',
  idle: '在线',
  running: '正在处理',
  restarting: 'agent 重启中…',
  unavailable: 'agent 不可用',
}

/** Re-renders every second while `active`, for countdowns. */
function useTick(active: boolean): void {
  const [, setNow] = useState(0)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
}

export function TopBar({
  status,
  binding,
  onReconnect,
  onSettings,
  onMenu,
}: {
  status: ConnectionStatus
  binding: Binding | null
  onReconnect: () => void
  onSettings: () => void
  /** Phones: a round menu button in place of the logo opens the drawer (panels and settings). */
  onMenu?: () => void
}) {
  useTick(status.phase === 'reconnecting')
  let state = 'connecting'
  let label = '连接中…'
  switch (status.phase) {
    case 'connected':
      state = status.agent.state === 'idle' || status.agent.state === 'running' ? 'connected' : 'degraded'
      label = AGENT_LABELS[status.agent.state] ?? status.agent.state
      break
    case 'reconnecting': {
      state = 'disconnected'
      const left = Math.max(0, Math.ceil((status.nextRetryAt - Date.now()) / 1000))
      label = left > 0 ? `${status.detail ?? '连接断开'}，${left} 秒后重试` : '正在重连…'
      break
    }
    case 'needs-attention':
      state = 'error'
      label = '需要处理'
      break
  }
  const title = binding ? `${binding.baseUrl} · ${status.phase === 'connected' ? (status.agent.model ?? '') : ''}` : ''
  return (
    <header className="topbar" data-tauri-drag-region>
      {onMenu ? (
        <button type="button" className="menu-button" aria-label="打开菜单" title="菜单" onClick={onMenu}>
          <MenuIcon />
        </button>
      ) : (
        <div className="brand" data-tauri-drag-region>
          <Logo />
          <span className="name">Circle</span>
        </div>
      )}
      {binding && (
        <div className="status" data-state={state} title={title}>
          <span className="dot" />
          <span className="status-text">{label}</span>
        </div>
      )}
      <div className="actions">
        {status.phase === 'reconnecting' && (
          <button className="ghost" onClick={onReconnect}>
            立即重连
          </button>
        )}
        {binding && (
          <button className="icon" aria-label="设置" title="设置" onClick={onSettings}>
            <GearIcon />
          </button>
        )}
      </div>
    </header>
  )
}

export function Banner({ status }: { status: ConnectionStatus }) {
  if (status.phase !== 'connected') return null
  if (status.agent.state === 'offline')
    return (
      <div className="banner" data-level="warn">
        <span className="banner-text">agent 容器没有连上服务器。消息会先排队，等它回来再处理。</span>
      </div>
    )
  if (status.agent.state === 'unavailable')
    return (
      <div className="banner" data-level="error">
        <span className="banner-text">agent 不可用：{status.agent.detail ?? ''}</span>
      </div>
    )
  return null
}
