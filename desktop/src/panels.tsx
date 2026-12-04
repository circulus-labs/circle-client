// The sidebar's panels, Circle's take on dsh's `sidebar.panellist`: each panel declares an id,
// an order, a label and an icon, and (optionally) the server feature it needs. A panel shows
// only when the server lists that feature in GET /v1/info, so a plugin's panel appears once the
// server behind it supports it, and an older server simply shows fewer panels.
//
// Adding a panel: add an entry here and a case in App's main area.
import type { ReactNode } from 'react'
import type { Feature } from './bridge'
import { PanelIcons } from './icons'

export type PanelId = 'chat' | 'feeds' | 'tasks' | 'reminders' | 'papers' | 'browser'

export interface Panel {
  id: PanelId
  label: string
  /** Lower comes first. */
  order: number
  icon: ReactNode
  /** SF Symbol for the native iOS tab bar. */
  symbol: string
  /** Shown only when the server has this feature. */
  feature?: Feature
}

export const PANELS: Panel[] = [
  { id: 'chat', label: '对话', order: 0, icon: PanelIcons.chat, symbol: 'bubble.left' },
  { id: 'feeds', label: '动态', order: 5, icon: PanelIcons.feeds, symbol: 'square.grid.2x2', feature: 'feeds' },
  { id: 'tasks', label: '定时任务', order: 8, icon: PanelIcons.tasks, symbol: 'clock.arrow.circlepath', feature: 'tasks' },
  { id: 'reminders', label: '目标', order: 10, icon: PanelIcons.reminders, symbol: 'checkmark.square', feature: 'reminders' },
  { id: 'papers', label: '文献', order: 20, icon: PanelIcons.papers, symbol: 'books.vertical', feature: 'papers' },
  { id: 'browser', label: '浏览器', order: 30, icon: PanelIcons.browser, symbol: 'globe', feature: 'browser' },
]


export function visiblePanels(features: readonly Feature[]): Panel[] {
  return PANELS.filter(p => !p.feature || features.includes(p.feature)).sort((a, b) => a.order - b.order)
}

const STORAGE_KEY = 'circle.panel'

/** The panel open last time on this device (a convenience; storage may be unavailable). */
export function rememberedPanel(): PanelId {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    if (PANELS.some(p => p.id === value)) return value as PanelId
  } catch {
    // no storage: start on the conversation
  }
  return 'chat'
}

export function rememberPanel(id: PanelId): void {
  try {
    localStorage.setItem(STORAGE_KEY, id)
  } catch {
    // not remembered; harmless
  }
}
