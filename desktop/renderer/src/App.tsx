// Root: keeps the shell's state (status, binding, timeline) in sync and picks the screen.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, cleanError, type AppState, type Attachment, type CardResponse, type TimelineItem } from './bridge'
import { ImageViewer } from './attachments'
import { Composer } from './components/Composer'
import { Conversation } from './components/Conversation'
import { Banner, TopBar } from './components/TopBar'
import { Welcome } from './components/Welcome'
import { Settings } from './settings/Settings'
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
  const [viewing, setViewing] = useState<Attachment | null>(null)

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

  const binding = state?.binding ?? null
  const status = state?.status ?? { phase: 'connecting' as const }
  const connected = status.phase === 'connected'
  const running = connected && status.agent.state === 'running'
  const ctx = useMemo(() => ({ binding, connected, onAnswer, onView: setViewing }), [binding, connected, onAnswer])

  if (!state) return null
  return (
    <>
      <TopBar status={status} binding={binding} onReconnect={() => void api.reconnect()} onSettings={() => setSettingsOpen(true)} />
      {!binding ? (
        <Welcome
          status={status}
          defaults={state.defaults}
          onPaired={next => {
            setState(next)
            setFollow(n => n + 1)
          }}
        />
      ) : (
        <>
          <Banner status={status} />
          <Conversation items={state.items} ctx={ctx} running={running} follow={follow} />
          <Composer running={running} canDrop={!settingsOpen} onStop={onStop} />
          <Settings
            open={settingsOpen}
            binding={binding}
            onClose={() => setSettingsOpen(false)}
            onSignOut={async () => {
              const next = await api.signOut()
              setSettingsOpen(false)
              setState(next)
            }}
          />
        </>
      )}
      <ImageViewer attachment={viewing} onClose={closeViewer} />
    </>
  )
}
