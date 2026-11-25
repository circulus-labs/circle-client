// The panel switcher. Wide windows: a narrow rail on the left (logo, one round button per panel,
// settings at the bottom), like Muse. Narrow windows and phones: a floating glass bar at the
// bottom with icon and label, in the spirit of iOS's tab bar; CSS picks the form (see
// .sidebar in app.css), the markup is the same. Where the platform has its own tab bar (iOS: a
// native Liquid Glass bar), the same tabs go there instead and the CSS bar hides.
import { useEffect, useRef, useState } from 'react'
import { api } from '../bridge'
import { Logo, PanelIcons } from '../icons'
import { SETTINGS_TAB, type Panel, type PanelId } from '../panels'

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

/** Fields that bring up the keyboard (or a picker) and WebKit's input accessory toolbar. */
function isEditable(element: Element | null): boolean {
  if (!element) return false
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true
  if (element instanceof HTMLInputElement) return !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(element.type)
  return element instanceof HTMLElement && element.isContentEditable
}

/**
 * True while the user is typing in a text field. `document.hasFocus()` matters on iOS: a field
 * focused from code (the composer's autoFocus) has no keyboard until the user taps it, and the
 * keyboard's ✓ ends editing by blurring the window, not the field.
 */
function useEditing(enabled: boolean): boolean {
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (!enabled) return
    // Checked a frame later, so moving focus between two fields does not flicker the bar.
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setEditing(document.hasFocus() && isEditable(document.activeElement)))
    }
    update()
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
    }
  }, [enabled])
  return editing
}

/**
 * Mirrors the switcher into the platform's tab bar; true while that bar is in use. The native
 * bar sits above the whole page, so it steps aside while a modal dialog is open, the way an iOS
 * sheet covers the tab bar, and while a text field has focus: the keyboard covers a system tab
 * bar, and WebKit's input accessory toolbar (∧ ∨ ✓; on its own at the bottom of the screen with
 * a hardware keyboard) would otherwise sit on top of ours. iOS reports that toolbar as a
 * zero-height keyboard, so the native side cannot tell; focus is the reliable signal.
 */
function useNativeTabs(panels: Panel[], active: PanelId, badges: Partial<Record<PanelId, number>>, onSelect: (id: PanelId) => void, onSettings: () => void): boolean {
  const [shown, setShown] = useState(false)
  const modal = useModalOpen(api.nativeTabs !== undefined)
  const editing = useEditing(api.nativeTabs !== undefined)
  const handlers = useRef({ onSelect, onSettings })
  handlers.current = { onSelect, onSettings }

  useEffect(() => {
    const tabs = api.nativeTabs
    if (!tabs) return
    const off = tabs.onSelect(id => (id === SETTINGS_TAB.id ? handlers.current.onSettings() : handlers.current.onSelect(id as PanelId)))
    return () => {
      off()
      void tabs.set([], '').catch(() => {})
    }
  }, [])

  const badgeKey = panels.map(p => badges[p.id] ?? 0).join(',')
  useEffect(() => {
    const tabs = api.nativeTabs
    if (!tabs) return
    const counts = badgeKey.split(',').map(Number)
    const items = [...panels.map((p, i) => ({ id: p.id, label: p.label, symbol: p.symbol, badge: counts[i] || undefined })), { ...SETTINGS_TAB, action: true }]
    tabs.set(modal || editing ? [] : items, active).then(
      () => setShown(true),
      () => setShown(false),
    )
  }, [panels, active, badgeKey, modal, editing])

  useEffect(() => {
    document.body.toggleAttribute('data-native-tabs', shown)
    return () => document.body.removeAttribute('data-native-tabs')
  }, [shown])
  return shown
}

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
  const native = useNativeTabs(panels, active, badges, onSelect, onSettings)
  return (
    <nav className="sidebar" aria-label="面板" hidden={native}>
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
