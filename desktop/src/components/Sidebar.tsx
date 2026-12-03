// The panel switcher. Wide windows: a narrow rail on the left (logo, one round button per panel,
// settings at the bottom), like Muse. Narrow windows: a floating glass bar at the bottom with icon
// and label. CSS picks between those two (see .sidebar in app.css), the markup is the same.
// Phones (iOS): as in Muse's app, the panels are a native Liquid Glass tab bar at the bottom, and
// a drawer that slides in from the left (opened by the round menu button in the top bar) lists
// them again with settings at the bottom.
import { useEffect, useRef, useState } from 'react'
import { api } from '../bridge'
import { Logo, PanelIcons } from '../icons'
import type { Panel, PanelId } from '../panels'

/** True while a modal <dialog> (settings, the image viewer) covers the page. */
function useModalOpen(enabled: boolean): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const observer = new MutationObserver(() => setOpen(document.querySelector('dialog[open]') !== null))
    observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ['open'] })
    return () => observer.disconnect()
  }, [enabled])
  return open
}

/**
 * Mirrors the panels into the platform's tab bar. The native bar sits above the whole page, so it
 * steps aside while a modal dialog or the drawer is open, the way an iOS sheet covers the tab bar.
 */
function useNativeTabs(enabled: boolean, panels: Panel[], active: PanelId, badges: Partial<Record<PanelId, number>>, onSelect: (id: PanelId) => void, covered: boolean) {
  const tabs = enabled ? api.nativeTabs : undefined
  const modal = useModalOpen(tabs !== undefined)
  const [shown, setShown] = useState(false)
  const select = useRef(onSelect)
  select.current = onSelect

  useEffect(() => {
    if (!tabs) return
    const off = tabs.onSelect(id => select.current(id as PanelId))
    return () => {
      off()
      void tabs.set([], '').catch(() => {})
    }
  }, [tabs])

  const badgeKey = panels.map(p => badges[p.id] ?? 0).join(',')
  const hidden = modal || covered
  useEffect(() => {
    if (!tabs) return
    const counts = badgeKey.split(',').map(Number)
    const items = panels.map((p, i) => ({ id: p.id, label: p.label, symbol: p.symbol, badge: counts[i] || undefined }))
    tabs.set(hidden ? [] : items, active).then(
      () => setShown(true),
      () => setShown(false),
    )
  }, [tabs, panels, active, badgeKey, hidden])

  // The page keeps room for the bar even while it is stepped aside, so nothing jumps.
  useEffect(() => {
    document.body.toggleAttribute('data-native-tabs', shown)
    return () => document.body.removeAttribute('data-native-tabs')
  }, [shown])
}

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
  useNativeTabs(drawer !== undefined, panels, active, badges, onSelect, drawer?.open ?? false)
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
