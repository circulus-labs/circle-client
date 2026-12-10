// Root: keeps the shell's state (status, binding, timeline, reminders, feed) in sync and picks the
// screen. Once paired: the sidebar (the panels the server supports) and the open panel.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, cleanError, type AppState, type Attachment, type CardResponse, type TimelineItem } from './bridge'
import { ImageViewer } from './attachments'
import { Composer } from './components/Composer'
import { Conversation } from './components/Conversation'
import { Feeds } from './components/Feeds'
import { Papers } from './components/Papers'
import { BrowserView } from './components/BrowserView'
import { Reminders } from './components/Reminders'
import { Tasks } from './components/Tasks'
import { Sidebar } from './components/Sidebar'
import { Island } from './components/Island'
import { Banner, TopBar } from './components/TopBar'
import { Welcome } from './components/Welcome'
import { isOverdue, toolLabel } from './format'
import { CloseIcon, MenuIcon } from './icons'
import { rememberedPanel, rememberPanel, visiblePanels, type PanelId } from './panels'
import { Settings, type Pane } from './settings/Settings'
import { useToast } from './toasts'

/** Replaces items by key, appending new ones in order. */
function merge(items: TimelineItem[], changed: TimelineItem[]): TimelineItem[] {
  const next = [...items]
  const index = new Map(next.map((item, i) => [item.key, i]))
  for (const item of changed) {
    const at = index.get(item.key)
    if (at === undefined) {
      index.set(item.key, next.length)
      next.push(item)
    } else next[at] = item
  }
  return next
}

export function App() {
  const toast = useToast()
  const [state, setState] = useState<AppState | null>(null)
  const [follow, setFollow] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsPane, setSettingsPane] = useState<Pane | undefined>(undefined)
  // Phones: the panels and settings live in a drawer behind the top bar's menu button.
  const phone = api.platform === 'ios'
  const [drawerOpen, setDrawerOpen] = useState(false)
  const closeDrawer = useCallback(() => setDrawerOpen(false), [])
  const drawer = useMemo(() => (phone ? { open: drawerOpen, onClose: closeDrawer } : undefined), [phone, drawerOpen, closeDrawer])
  const [viewing, setViewing] = useState<Attachment | null>(null)
  const [panel, setPanel] = useState<PanelId>(rememberedPanel)
  const [browserPreview, setBrowserPreview] = useState(false)
  const browserTrigger = useRef<HTMLButtonElement>(null)
  /** The card the island holds; the conversation leaves it out. */
  const [islandCard, setIslandCard] = useState<string | undefined>()
  /** The torn-receipt line at compactions (a model setting, on unless the user turned it off). */
  const [compactDivider, setCompactDivider] = useState(true)

  useEffect(() => {
    const offs = [
      api.onStatus(status => setState(s => s && { ...s, status })),
      api.onBinding(binding => setState(s => s && { ...s, binding })),
      api.onReset(items => {
        setState(s => s && { ...s, items })
        setFollow(n => n + 1)
      }),
      api.onItems(changed => {
        setState(s => s && { ...s, items: merge(s.items, changed) })
        // Your own new message and a new card bring the view to the bottom.
        if (changed.some(i => (i.kind === 'user' && i.pending) || (i.kind === 'card' && i.status === 'open'))) setFollow(n => n + 1)
      }),
      api.onToast(t => toast(t.level, t.text)),
      api.onFeatures(features => setState(s => s && { ...s, features })),
      api.onReminders(reminders => setState(s => s && { ...s, reminders })),
      api.onPapers(papers => setState(s => s && { ...s, papers })),
      api.onFeeds(feeds => setState(s => s && { ...s, feeds })),
      api.onAccount(account => setState(s => s && { ...s, account })),
      api.onSettings(settings => setCompactDivider(settings.compactDivider !== false)),
    ]
    api.state().then(initial => {
      setState(initial)
      setFollow(n => n + 1)
    })
    return () => offs.forEach(off => off())
  }, [toast])

  const onAnswer = useCallback(
    async (cardId: string, response: CardResponse) => {
      try {
        await api.answer(cardId, response)
      } catch (error) {
        toast('error', cleanError(error))
      }
    },
    [toast],
  )
  const onStop = useCallback(async () => {
    try {
      await api.abort()
    } catch (error) {
      toast('error', cleanError(error))
    }
  }, [toast])
  const closeViewer = useCallback(() => setViewing(null), [])
  const closeBrowserPreview = () => {
    setBrowserPreview(false)
    browserTrigger.current?.focus()
  }
  const selectPanel = useCallback((id: PanelId) => {
    if (id !== 'chat') setBrowserPreview(false)
    setPanel(id)
    rememberPanel(id)
  }, [])
  /** A request from a panel (e.g. 文献's 精读): sent as the user's message, then the conversation shows. */
  const askAgent = useCallback(
    async (text: string, attachments: Attachment[] = []) => {
      try {
        await api.send(text, attachments)
        selectPanel('chat')
      } catch (error) {
        toast('error', cleanError(error))
      }
    },
    [selectPanel, toast],
  )

  const binding = state?.binding ?? null
  const status = state?.status ?? { phase: 'connecting' as const }
  const connected = status.phase === 'connected'
  const running = connected && status.agent.state === 'running'
  // The setting lives on the server; read it once connected (settings events keep it current).
  const hasSettings = state?.features.includes('settings') ?? false
  useEffect(() => {
    if (!connected || !hasSettings) return
    let live = true
    api
      .settings()
      .then(r => live && setCompactDivider(r.compactDivider !== false))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [connected, hasSettings])
  const ctx = useMemo(
    () => ({ binding, connected, onAnswer, onView: setViewing, onOpenPanel: selectPanel, compactDivider }),
    [binding, connected, onAnswer, selectPanel, compactDivider],
  )
  const panels = useMemo(() => visiblePanels(state?.features ?? []), [state?.features])
  const openCards = useMemo(() => (state?.items ?? []).filter((i): i is Extract<TimelineItem, { kind: 'card' }> => i.kind === 'card' && i.status === 'open'), [state?.items])
  // The step the agent is on: the newest tool call still running (the island shows its name).
  const step = useMemo(() => {
    const items = state?.items ?? []
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!
      if (item.kind === 'user') break
      if (item.kind === 'tool' && item.status === 'running' && item.name !== 'ask_user_question' && item.name !== 'secrets_request') return toolLabel(item.name)
    }
    return undefined
  }, [state?.items])
  const overdue = useMemo(() => (state?.reminders ?? []).filter(r => isOverdue(r)).length, [state?.reminders])

  if (!state) return null
  if (!binding)
    return (
      <>
        <TopBar status={status} binding={binding} onReconnect={() => void api.reconnect()} onSettings={() => setSettingsOpen(true)} />
        <Welcome
          status={status}
          defaults={state.defaults}
          onPaired={next => {
            setState(next)
            setFollow(n => n + 1)
          }}
        />
      </>
    )

  // A panel the server does not offer (an older server, or before the first connection) falls back to the conversation.
  const shown: PanelId = panels.some(p => p.id === panel) ? panel : 'chat'
  const canPreviewBrowser = panels.some(p => p.id === 'browser')
  const previewOpen = canPreviewBrowser && browserPreview
  return (
    <>
      <div className="app" data-panel={shown}>
        <Sidebar panels={panels} active={shown} badges={{ reminders: overdue }} onSelect={selectPanel} onSettings={() => setSettingsOpen(true)} drawer={drawer} />
        <div className="app-main">
          {/* No top bar once paired: only the island, floating at the top centre. The strip it sits in drags the window. */}
          <header className="topbar island-bar" data-tauri-drag-region>
            {phone && (
              <button type="button" className="menu-button" aria-label="打开菜单" title="菜单" onClick={() => setDrawerOpen(true)}>
                <MenuIcon />
              </button>
            )}
            <Island
              status={status}
              running={running}
              step={step}
              cards={openCards}
              ctx={ctx}
              browser={shown === 'chat' && canPreviewBrowser ? { open: previewOpen, triggerRef: browserTrigger, onToggle: () => setBrowserPreview(open => !open) } : undefined}
              onReconnect={() => void api.reconnect()}
              onCardShown={setIslandCard}
            />
          </header>
          <Banner status={status} />
          {shown === 'chat' && (
            <div className="chat-workspace">
              <Conversation items={state.items} hide={islandCard} ctx={ctx} running={running} follow={follow} dock={<Composer running={running} canDrop={!settingsOpen} onStop={onStop} onOpenSettings={pane => { setSettingsPane(pane); setSettingsOpen(true) }} />} />
              {previewOpen && (
                <aside
                  id="chat-browser-preview"
                  className="chat-browser-preview"
                  aria-labelledby="chat-browser-heading"
                  onKeyDown={event => {
                    if (event.key === 'Escape') closeBrowserPreview()
                  }}
                >
                  <div className="chat-browser-heading">
                    <h2 id="chat-browser-heading">Agent 浏览器</h2>
                    <button type="button" className="icon" aria-label="关闭浏览器预览" onClick={closeBrowserPreview} autoFocus>
                      <CloseIcon />
                    </button>
                  </div>
                  <BrowserView connected={connected} interactive={state.features.includes('browser-input')} />
                </aside>
              )}
            </div>
          )}
          {shown === 'feeds' && <Feeds feed={state.feeds} connected={connected} onAsk={askAgent} />}
          {shown === 'tasks' && <Tasks reminders={state.reminders} connected={connected} />}
          {shown === 'reminders' && <Reminders reminders={state.reminders} connected={connected} />}
          {shown === 'papers' && <Papers library={state.papers} connected={connected} onAsk={askAgent} />}
          {shown === 'browser' && <BrowserView connected={connected} interactive={state.features.includes('browser-input')} />}
        </div>
      </div>
      <Settings
        open={settingsOpen}
        binding={binding}
        features={state.features}
        account={state.account}
        accountServer={state.defaults.accountServer}
        initialPane={settingsPane}
        onClose={() => {
          setSettingsOpen(false)
          setSettingsPane(undefined)
        }}
        onSignOut={async () => {
          const next = await api.signOut()
          setBrowserPreview(false)
          setSettingsOpen(false)
          setState(next)
        }}
      />
      <ImageViewer attachment={viewing} onClose={closeViewer} />
    </>
  )
}
