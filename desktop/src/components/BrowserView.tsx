// The 浏览器 panel: the agent's browser, live and watch-only. The agent's browser runs headless in
// its container; this panel subscribes only while it is open, so nothing streams otherwise.
import { useEffect, useState } from 'react'
import { api } from '../bridge'

type BrowserState = { state: 'waiting' | 'idle' | 'lost' } | { state: 'live'; src: string; url: string }

function browserLink(address: string): string | null {
  try {
    const url = new URL(address)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.href
  } catch {
    // The browser can be between pages or on an internal URL.
  }
  return null
}

export function BrowserView({ connected }: { connected: boolean }) {
  const [view, setView] = useState<BrowserState>({ state: 'waiting' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    setView({ state: 'waiting' })
    if (!connected) return
    const stop = api.watchBrowser(
      message => {
        if (message.event === 'frame') {
          setView({ state: 'live', src: `data:${message.mime};base64,${message.data}`, url: message.url })
        } else if (message.event === 'idle') {
          setView({ state: 'idle' })
        }
      },
      () => setView({ state: 'lost' }),
    )
    return stop
  }, [connected, attempt])

  const frame = connected && view.state === 'live' ? view : null
  const lost = connected && view.state === 'lost'
  const status = !connected ? '离线：连上 agent 后显示' : lost ? '画面断开了' : view.state === 'idle' ? 'agent 现在没有打开浏览器' : '连接中…'
  const externalUrl = frame ? browserLink(frame.url) : null

  return (
    <section className="browser-view">
      <header className="browser-bar">
        <span className={`browser-dot${frame ? ' live' : ''}`} aria-hidden="true" />
        <span className="browser-url" title={frame?.url}>
          {frame?.url ?? status}
        </span>
        {externalUrl && <a className="browser-open" href={externalUrl} target="_blank" rel="noreferrer">在系统浏览器打开</a>}
        {lost && (
          <button type="button" className="ghost small" onClick={() => setAttempt(n => n + 1)}>
            重新连接
          </button>
        )}
      </header>
      <div className="browser-stage">
        {frame ? (
          <img src={frame.src} alt={`agent 的浏览器：${frame.url}`} draggable={false} />
        ) : (
          <p className="muted">{connected ? 'agent 用浏览器时，这里会实时显示它看到的页面。只能看，不能操作。' : status}</p>
        )}
      </div>
    </section>
  )
}
