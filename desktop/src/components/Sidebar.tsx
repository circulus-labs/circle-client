// The panel switcher. Wide windows: a narrow rail on the left (logo, one round button per panel,
// settings at the bottom), like Muse. Narrow windows: a floating glass bar at the bottom with icon
// and label. CSS picks between those two (see .sidebar in app.css), the markup is the same.
// Phones (iOS): a drawer that slides in from the left, opened by the round menu button in the
// top bar, with the panels as rows and settings at the bottom, as in Muse's app.
import { useEffect } from 'react'
import { Logo, PanelIcons } from '../icons'
import type { Panel, PanelId } from '../panels'

export function Sidebar({
  panels,
  active,
  badges,
  onSelect,
  onSettings,
  drawer,
}: {
  panels: Panel[]
  active: PanelId
  /** A small count on a panel's button, e.g. overdue reminders. */
  badges: Partial<Record<PanelId, number>>
  onSelect: (id: PanelId) => void
  onSettings: () => void
  /** Phones: the switcher is a drawer, shown while `open`. */
  drawer?: { open: boolean; onClose: () => void }
}) {
  const closeDrawer = drawer?.onClose
  useEffect(() => {
    if (!drawer?.open || !closeDrawer) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeDrawer()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawer?.open, closeDrawer])

  // In the drawer, picking anything also closes it.
  const pick = (then: () => void) => () => {
    then()
    closeDrawer?.()
  }
  const nav = (
    <nav className={drawer ? 'sidebar drawer' : 'sidebar'} aria-label="面板" data-open={drawer?.open || undefined} inert={drawer && !drawer.open ? true : undefined}>
      <div className="sidebar-logo" data-tauri-drag-region>
        <Logo />
        {drawer && <span className="sidebar-title">Circle</span>}
      </div>
      {drawer && <div className="sidebar-section">面板</div>}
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
              onClick={pick(() => onSelect(panel.id))}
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
      <button type="button" className="sidebar-item sidebar-settings" aria-label="设置" title="设置" onClick={pick(onSettings)}>
        <span className="sidebar-icon">{PanelIcons.settings}</span>
        <span className="sidebar-label">设置</span>
      </button>
    </nav>
  )
  if (!drawer) return nav
  return (
    <>
      <div className="drawer-backdrop" data-open={drawer.open || undefined} aria-hidden="true" onClick={drawer.onClose} />
      {nav}
    </>
  )
}
