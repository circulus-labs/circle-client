// The 浏览器 panel: the agent's browser, live. The agent's browser runs headless in its container;
// this panel subscribes only while it is open, so nothing streams otherwise.
//
// With feature "browser-input" the user can also drive it: a click, a key or a scroll on the
// picture takes the browser over (the agent's page actions wait), and 交还给 Circle hands it back.
// Coordinates go out as fractions of the picture, so the panel's size does not matter. Typing goes
// through a hidden textarea, so IME (Chinese) and paste work like in any text field.
import { useEffect, useRef, useState } from 'react'
import { api, type BrowserInput, type BrowserWatch } from '../bridge'
import { BackIcon, RefreshIcon } from '../icons'

type BrowserState = { state: 'waiting' | 'idle' | 'lost' } | { state: 'live'; src: string; url: string }

/** Keys sent as keys; everything else typed arrives through the textarea as text. */
const NAMED_KEYS = new Set(['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])
/** A touch that moves less than this is a tap. */
const TAP_SLOP = 8

function browserLink(address: string): string | null {
  try {
    const url = new URL(address)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.href
  } catch {
    // The browser can be between pages or on an internal URL.
  }
  return null
}

export function BrowserView({ connected, interactive = false }: { connected: boolean; interactive?: boolean }) {
  const [view, setView] = useState<BrowserState>({ state: 'waiting' })
  const [attempt, setAttempt] = useState(0)
  const [byUser, setByUser] = useState(false)
  const [address, setAddress] = useState<string | null>(null) // being edited
  const watch = useRef<BrowserWatch | null>(null)
  const screen = useRef<HTMLImageElement>(null)
  const keys = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setView({ state: 'waiting' })
    setByUser(false)
    if (!connected) return
    const current = api.watchBrowser(
      message => {
        if (message.event === 'frame') setView({ state: 'live', src: `data:${message.mime};base64,${message.data}`, url: message.url })
        else if (message.event === 'idle') setView({ state: 'idle' })
        else if (message.event === 'control') setByUser(message.by === 'user')
      },
      () => setView({ state: 'lost' }),
    )
    watch.current = current
    return () => {
      watch.current = null
      current.stop()
    }
  }, [connected, attempt])

  const frame = connected && view.state === 'live' ? view : null
  const lost = connected && view.state === 'lost'
  const canDrive = interactive && connected && !lost && view.state !== 'waiting'
  const status = !connected ? '离线：连上 agent 后显示' : lost ? '画面断开了' : view.state === 'idle' ? 'agent 现在没有打开浏览器' : '连接中…'
  const externalUrl = frame ? browserLink(frame.url) : null

  const send = (input: BrowserInput) => watch.current?.send({ type: 'input', input })
  const handBack = () => {
    watch.current?.send({ type: 'control', take: false })
    keys.current?.blur()
  }

  /** Where a pointer is on the picture, as fractions of it. */
  const pointAt = (clientX: number, clientY: number) => {
    const rect = screen.current!.getBoundingClientRect()
    const clamp = (n: number) => Math.min(1, Math.max(0, n))
    return { x: clamp((clientX - rect.left) / rect.width), y: clamp((clientY - rect.top) / rect.height) }
  }

  // Pointer state between events: touches scroll and tap, mice click and drag.
  const pointer = useRef<{ id: number; touch: boolean; x: number; y: number; moved: boolean; button: 'left' | 'right' | 'middle' } | null>(null)
  const pendingMove = useRef<{ x: number; y: number } | null>(null)
  const pendingWheel = useRef<{ x: number; y: number; dx: number; dy: number } | null>(null)
  const flush = useRef(0)
  const schedule = () => {
    if (flush.current) return
    flush.current = requestAnimationFrame(() => {
      flush.current = 0
      if (pendingMove.current) send({ type: 'mouse', action: 'move', ...pendingMove.current })
      if (pendingWheel.current) send({ type: 'mouse', action: 'wheel', ...pendingWheel.current })
      pendingMove.current = null
      pendingWheel.current = null
    })
  }
  useEffect(() => () => cancelAnimationFrame(flush.current), [])

  /** Page pixels per screen pixel, for turning a finger's drag into a scroll. */
  const pageScale = () => {
    const img = screen.current!
    return img.naturalWidth && img.clientWidth ? img.naturalWidth / img.clientWidth : 1
  }

  const onPointerDown = (event: React.PointerEvent<HTMLImageElement>) => {
    if (!canDrive) return
    event.preventDefault()
    keys.current?.focus({ preventScroll: true })
    const button = event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left'
    pointer.current = { id: event.pointerId, touch: event.pointerType === 'touch', x: event.clientX, y: event.clientY, moved: false, button }
    event.currentTarget.setPointerCapture(event.pointerId)
    if (event.pointerType !== 'touch') send({ type: 'mouse', action: 'down', ...pointAt(event.clientX, event.clientY), button, clickCount: Math.max(1, event.detail) })
  }

  const onPointerMove = (event: React.PointerEvent<HTMLImageElement>) => {
    if (!canDrive) return
    const down = pointer.current?.id === event.pointerId ? pointer.current : null
    if (down?.touch) {
      // A finger drags the page, like scrolling on a phone.
      const dx = event.clientX - down.x
      const dy = event.clientY - down.y
      if (!down.moved && Math.hypot(dx, dy) < TAP_SLOP) return
      down.moved = true
      down.x = event.clientX
      down.y = event.clientY
      const scale = pageScale()
      const wheel = pendingWheel.current ?? { ...pointAt(event.clientX, event.clientY), dx: 0, dy: 0 }
      pendingWheel.current = { ...wheel, dx: wheel.dx - dx * scale, dy: wheel.dy - dy * scale }
      return schedule()
    }
    // Hovering only matters once the user has the browser; before that it would take it over.
    if (!down && !byUser) return
    pendingMove.current = pointAt(event.clientX, event.clientY)
    schedule()
  }

  const onPointerUp = (event: React.PointerEvent<HTMLImageElement>) => {
    const down = pointer.current?.id === event.pointerId ? pointer.current : null
    pointer.current = null
    if (!canDrive || !down) return
    const at = pointAt(event.clientX, event.clientY)
    if (down.touch) {
      if (down.moved) return
      send({ type: 'mouse', action: 'down', ...at, button: 'left', clickCount: 1 })
      send({ type: 'mouse', action: 'up', ...at, button: 'left', clickCount: 1 })
      return
    }
    send({ type: 'mouse', action: 'up', ...at, button: down.button, clickCount: Math.max(1, event.detail) })
  }

  const onWheel = (event: React.WheelEvent<HTMLImageElement>) => {
    if (!canDrive) return
    const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1
    const wheel = pendingWheel.current ?? { ...pointAt(event.clientX, event.clientY), dx: 0, dy: 0 }
    pendingWheel.current = { ...wheel, dx: wheel.dx + event.deltaX * unit, dy: wheel.dy + event.deltaY * unit }
    schedule()
  }

  // Wheel listeners from React are passive: stop the panel itself scrolling with a real one.
  useEffect(() => {
    const img = screen.current
    if (!img || !canDrive) return
    const stop = (event: WheelEvent) => event.preventDefault()
    img.addEventListener('wheel', stop, { passive: false })
    return () => img.removeEventListener('wheel', stop)
  }, [canDrive, frame !== null])

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.key === 'Process') return
    const shortcut = event.metaKey || event.ctrlKey
    if (shortcut && /^[a-z0-9]$/i.test(event.key)) {
      if (event.key.toLowerCase() === 'v') return // the paste event brings the text
      event.preventDefault()
      return send({ type: 'key', action: 'press', key: event.key.toLowerCase(), modifiers: ['ControlOrMeta', ...(event.shiftKey ? (['Shift'] as const) : [])] })
    }
    if (NAMED_KEYS.has(event.key)) {
      event.preventDefault()
      const modifiers = [...(event.shiftKey ? (['Shift'] as const) : []), ...(event.altKey ? (['Alt'] as const) : []), ...(shortcut ? (['ControlOrMeta'] as const) : [])]
      send({ type: 'key', action: 'press', key: event.key, modifiers })
    }
  }

  const sendTyped = (target: HTMLTextAreaElement) => {
    const text = target.value
    target.value = ''
    if (text) send({ type: 'text', text })
  }

  const openAddress = () => {
    const value = (address ?? '').trim()
    setAddress(null)
    if (value) send({ type: 'nav', action: 'open', url: value })
  }

  return (
    <section className="browser-view" data-driving={byUser || undefined}>
      <header className="browser-bar">
        {interactive && (
          <span className="browser-nav">
            <button type="button" className="icon" aria-label="后退" title="后退" disabled={!frame} onClick={() => send({ type: 'nav', action: 'back' })}>
              <BackIcon />
            </button>
            <button type="button" className="icon browser-forward" aria-label="前进" title="前进" disabled={!frame} onClick={() => send({ type: 'nav', action: 'forward' })}>
              <BackIcon />
            </button>
            <button type="button" className="icon" aria-label="刷新" title="刷新" disabled={!frame} onClick={() => send({ type: 'nav', action: 'reload' })}>
              <RefreshIcon />
            </button>
          </span>
        )}
        <span className={`browser-dot${frame ? ' live' : ''}`} aria-hidden="true" />
        {canDrive ? (
          <input
            className="browser-url browser-address"
            aria-label="网址"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            value={address ?? frame?.url ?? ''}
            placeholder="输入网址，在 agent 的浏览器里打开"
            onFocus={event => {
              setAddress(frame?.url ?? '')
              event.currentTarget.select()
            }}
            onChange={event => setAddress(event.target.value)}
            onBlur={() => setAddress(null)}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                openAddress()
                event.currentTarget.blur()
              } else if (event.key === 'Escape') event.currentTarget.blur()
            }}
          />
        ) : (
          <span className="browser-url" title={frame?.url}>
            {frame?.url ?? status}
          </span>
        )}
        {byUser ? (
          <button type="button" className="primary small browser-handback" onClick={handBack}>
            交还给 Circle
          </button>
        ) : (
          externalUrl && (
            <a className="browser-open" href={externalUrl} target="_blank" rel="noreferrer">
              在系统浏览器打开
            </a>
          )
        )}
        {lost && (
          <button type="button" className="ghost small" onClick={() => setAttempt(n => n + 1)}>
            重新连接
          </button>
        )}
      </header>
      {interactive && frame && (
        <p className="browser-hint" role="status">
          {byUser ? '你正在操作这个浏览器，Circle 会等你交还。三分钟不操作会自动交还。' : '点击画面就能接管，比如登录、过验证码。'}
        </p>
      )}
      <div className="browser-stage">
        {frame ? (
          <div className="browser-screen">
            <img
              ref={screen}
              src={frame.src}
              alt={`agent 的浏览器：${frame.url}`}
              draggable={false}
              data-drivable={canDrive || undefined}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={() => (pointer.current = null)}
              onWheel={onWheel}
              onContextMenu={event => canDrive && event.preventDefault()}
            />
            {canDrive && (
              <textarea
                ref={keys}
                className="browser-keys"
                aria-label="在 agent 的浏览器里输入"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onKeyDown={onKeyDown}
                onInput={event => {
                  if (!(event.nativeEvent as InputEvent).isComposing) sendTyped(event.currentTarget)
                }}
                onCompositionEnd={event => sendTyped(event.currentTarget)}
                onPaste={event => {
                  event.preventDefault()
                  const text = event.clipboardData.getData('text/plain')
                  if (text) send({ type: 'text', text: text.slice(0, 2000) })
                }}
              />
            )}
          </div>
        ) : (
          <div className="browser-empty">
            <p className="muted">
              {connected
                ? interactive
                  ? 'agent 用浏览器时，这里会实时显示它看到的页面。你也可以在上面输入网址自己打开。'
                  : 'agent 用浏览器时，这里会实时显示它看到的页面。只能看，不能操作。'
                : status}
            </p>
          </div>
        )}
      </div>
    </section>
  )
}
