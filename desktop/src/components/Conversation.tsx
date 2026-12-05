// The one conversation, oldest first. Stays pinned to the bottom while you are near it, and
// jumps there for your own messages and new cards (`follow` changes).
// The composer (`dock`) floats over the bottom of the list: messages scroll on underneath it,
// and the list is padded by the dock's height so the last message can still clear it.
// Scrolled far up, a round button above the dock jumps back to the newest message.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { TimelineItem } from '../bridge'
import { ArrowDownIcon, Logo } from '../icons'
import { useVerbose } from '../prefs'
import { useDeleted } from '../messages'
import { TimelineRow, type ItemContext } from './items'

const NEAR_BOTTOM = 120
/** How far above the bottom before the jump button shows. */
const FAR_FROM_BOTTOM = 400

export function Conversation({ items, hide, ctx, running, follow, dock }: {
  items: TimelineItem[]
  /** An item shown elsewhere (the card the island holds). */
  hide?: string
  ctx: ItemContext
  running: boolean
  follow: number
  dock: ReactNode
}) {
  const scroller = useRef<HTMLElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [away, setAway] = useState(false)
  const [dockHeight, setDockHeight] = useState(0)

  const toBottom = () => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }
  useLayoutEffect(() => {
    if (stick.current) toBottom()
  }, [items, dockHeight])
  useLayoutEffect(toBottom, [follow])
  useLayoutEffect(() => {
    if (running) toBottom()
  }, [running])

  // The dock grows with the text and attachments; keep the list's bottom padding in step.
  useEffect(() => {
    const el = dockRef.current
    if (!el) return
    const observer = new ResizeObserver(() => setDockHeight(el.offsetHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // The list gets shorter when the on-screen keyboard comes up (or the window shrinks); stay on
  // the newest message if you were there.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (stick.current) toBottom()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const onScroll = () => {
    const el = scroller.current!
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    stick.current = distance < NEAR_BOTTOM
    setAway(distance > FAR_FROM_BOTTOM)
  }

  // Touch screens: touching the conversation (to scroll or tap) closes the keyboard, as in
  // Messages. iOS has no ✓ toolbar to do it (the glass plugin removes it). Only the composer:
  // a field inside a card keeps its focus.
  const closeKeyboard = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType !== 'touch') return
    const active = document.activeElement
    if (active instanceof HTMLElement && active.closest('.dock')) active.blur()
  }

  const jump = () => {
    const el = scroller.current
    if (!el) return
    stick.current = true
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  // Tool calls only in 详细模式: otherwise the island names the step the agent is on.
  const verbose = useVerbose()
  const deleted = useDeleted()
  const visible = items.filter(item => item.key !== hide && !deleted.has(item.key) && !(item.kind === 'tool' && (!verbose || item.name === 'ask_user_question')))
  return (
    <div className="chat">
      <main id="scroller" ref={scroller} onScroll={onScroll} onPointerDown={closeKeyboard} style={{ paddingBottom: `calc(${dockHeight + 16}px + var(--tabbar-space, 0px))` }}>
        <div className="conversation" id="conversation">
          {visible.length === 0 && (
            <div className="empty" id="empty">
              <Logo className="empty-logo" />
            </div>
          )}
          {visible.map(item => (
            <TimelineRow key={item.key} item={item} ctx={ctx} />
          ))}
        </div>
        {running && (
          <div className="working">
            <span className="pulse">
              <i />
              <i />
              <i />
            </span>
            <span className="working-text">Circle 正在处理…</span>
          </div>
        )}
      </main>
      <div className="dock" ref={dockRef}>
        <button type="button" className={`jump${away ? ' shown' : ''}`} aria-label="回到最新消息" title="回到最新消息" tabIndex={away ? 0 : -1} onClick={jump}>
          <ArrowDownIcon />
        </button>
        {dock}
      </div>
    </div>
  )
}
