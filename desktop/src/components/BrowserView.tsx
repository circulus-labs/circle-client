// The 浏览器 panel: the agent's browser, live and watch-only. The agent's browser runs headless in
// its container; this panel subscribes only while it is open, so nothing streams otherwise.
import { useEffect, useState } from 'react'
import { api } from '../bridge'

interface Frame {
  src: string
  url: string
}

export function BrowserView({ connected }: { connected: boolean }) {
  const [frame, setFrame] = useState<Frame | null>(null)
  const [idle, setIdle] = useState(false)
  const [lost, setLost] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!connected) return
    setLost(false)
    const stop = api.watchBrowser(
      message => {
        if (message.event === 'frame') {
          setFrame({ src: `data:${message.mime};base64,${message.data}`, url: message.url })
          setIdle(false)
        } else if (message.event === 'idle') {
          setIdle(true)
        }
      },
      () => setLost(true),
    )
    return stop
  }, [connected, attempt])

  const status = !connected ? '离线：连上 agent 后显示' : lost ? '画面断开了' : idle ? 'agent 现在没有打开浏览器' : frame ? '实时' : '连接中…'

  return (
    <section className="browser-view">
      <header className="browser-bar">
        <span className={`browser-dot${!idle && frame && !lost && connected ? ' live' : ''}`} aria-hidden="true" />
        <span className="browser-url" title={frame?.url}>
          {idle || !frame ? status : frame.url}
        </span>
        {lost && connected && (
          <button type="button" className="ghost small" onClick={() => setAttempt(n => n + 1)}>
            重新连接
          </button>
        )}
      </header>
      <div className="browser-stage">
        {frame && !idle ? (
          <img src={frame.src} alt={`agent 的浏览器：${frame.url}`} draggable={false} />
        ) : (
          <p className="muted">{connected ? 'agent 用浏览器时，这里会实时显示它看到的页面。只能看，不能操作。' : status}</p>
        )}
      </div>
    </section>
  )
}
