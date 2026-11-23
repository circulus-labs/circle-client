// The panel switcher. Wide windows: a narrow rail on the left (logo, one round button per panel,
// settings at the bottom), like Muse. Narrow windows and phones: a floating glass bar at the
// bottom with icon and label, in the spirit of iOS's tab bar; CSS picks the form (see
// .sidebar in app.css), the markup is the same.
import { Logo, PanelIcons } from '../icons'
import type { Panel, PanelId } from '../panels'

export function Sidebar({
  panels,
  active,
  badges,
  onSelect,
  onSettings,
}: {
  panels: Panel[]
  active: PanelId
  /** A small count on a panel's button, e.g. overdue reminders. */
  badges: Partial<Record<PanelId, number>>
  onSelect: (id: PanelId) => void
  onSettings: () => void
}) {
  return (
    <nav className="sidebar" aria-label="面板">
      <div className="sidebar-logo" data-tauri-drag-region>
        <Logo />
      </div>
      <div className="sidebar-items">
        {panels.map(panel => {
          const badge = badges[panel.id] ?? 0
          return (
            <button
              key={panel.id}
              type="button"
              className="sidebar-item"
              aria-current={panel.id === active ? 'page' : undefined}
              aria-label={badge > 0 ? `${panel.label}（${badge}）` : panel.label}
              title={panel.label}
              onClick={() => onSelect(panel.id)}
            >
              <span className="sidebar-icon">
                {panel.icon}
                {badge > 0 && <span className="sidebar-badge">{badge > 99 ? '99+' : badge}</span>}
              </span>
              <span className="sidebar-label">{panel.label}</span>
            </button>
          )
        })}
      </div>
      <button type="button" className="sidebar-item sidebar-settings" aria-label="设置" title="设置" onClick={onSettings}>
        <span className="sidebar-icon">{PanelIcons.settings}</span>
        <span className="sidebar-label">设置</span>
      </button>
    </nav>
  )
}
