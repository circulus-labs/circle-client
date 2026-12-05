// The one conversation, oldest first. Stays pinned to the bottom while you are near it, and
// jumps there for your own messages and new cards (`follow` changes).
// The composer (`dock`) floats over the bottom of the list: messages scroll on underneath it,
// and the list is padded by the dock's height so the last message can still clear it.
// Scrolled far up, a round button above the dock jumps back to the newest message.
// A message you send flies from the composer into place on a spring while the list scrolls up
// under it (Telegram-style): the composer notes where its text sat (launch.ts), and the new bubble
// starts there with no background and settles into a bubble on the way.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { TimelineItem } from '../bridge'
import { ArrowDownIcon, Logo } from '../icons'
import { takeLaunch } from '../launch'
import { useVerbose } from '../prefs'
import { reducedMotion, runSpring, type Spring } from '../spring'
import { TimelineRow, type ItemContext } from './items'

const NEAR_BOTTOM = 120
/** How far above the bottom before the jump button shows. */
const FAR_FROM_BOTTOM = 400
/** The sent message's flight: quick, barely any overshoot. */
const SEND_SPRING: Spring = { duration: 0.5, bounce: 0.12 }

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
  const list = useRef<HTMLDivElement>(null)
  /** Stops the flight in progress, if any; while one runs it owns the scroll position. */
  const flight = useRef<(() => void) | null>(null)
  const seen = useRef<Set<string> | null>(null)

  // Tool calls only in 详细模式: otherwise the island names the step the agent is on.
  const verbose = useVerbose()
  const visible = items.filter(item => item.key !== hide && !(item.kind === 'tool' && (!verbose || item.name === 'ask_user_question')))

  const toBottom = () => {
    const el = scroller.current
    if (el && !flight.current) el.scrollTop = el.scrollHeight
  }

  // Before the effects below scroll to the bottom: a message just sent from this composer starts
  // where its text was in the box, and the list keeps its scroll position for one frame.
  useLayoutEffect(() => {
    const before = seen.current
    seen.current = new Set(visible.map(item => item.key))
    if (!before) return
    const added = visible.filter(item => !before.has(item.key))
    const item = added.length === 1 ? added[0] : undefined
    if (item?.kind !== 'user' || !item.pending) return
    const launch = takeLaunch(item.text)
    const el = scroller.current
    const row = list.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(item.key)}"]`)
    if (!launch || !el || !row || reducedMotion()) return
    flight.current?.()

    const anchor = row.querySelector<HTMLElement>('.bubble') ?? row
    const style = getComputedStyle(anchor)
    const padLeft = parseFloat(style.paddingLeft)
    const padTop = parseFloat(style.paddingTop)
    // How far the list scrolls up under the message: from where it was, but never more than the
    // message's own height (scrolled far up, it jumps most of the way first).
    const start = Math.max(el.scrollTop, el.scrollHeight - el.clientHeight - row.offsetHeight - 32)
    let tx = 0
    let ty = 0
    stick.current = true
    row.classList.add('flying', 'launching')
    let settle = requestAnimationFrame(() => {
      settle = requestAnimationFrame(() => row.classList.remove('launching'))
    })
    const stop = runSpring(
      SEND_SPRING,
      p => {
        // The bottom is recomputed every frame: the dock shrinks back to one line meanwhile.
        const max = el.scrollHeight - el.clientHeight
        el.scrollTop = start + (max - start) * p
        const gap = max - el.scrollTop
        const rect = anchor.getBoundingClientRect()
        // Where the text starts now without our transform, and where it will rest at the bottom.
        const x = rect.left - tx + padLeft
        const y = rect.top - ty + padTop
        const restY = y - gap
        tx = (launch.x - x) * (1 - p)
        ty = launch.y + (restY - launch.y) * p - y
        row.style.transform = p >= 1 ? '' : `translate(${tx}px, ${ty}px)`
      },
      () => {
        cancelAnimationFrame(settle)
        row.classList.remove('flying', 'launching')
        flight.current = null
        toBottom()
      },
    )
    flight.current = stop
  })
  useEffect(() => () => flight.current?.(), [])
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

  return (
    <div className="chat">
      <main id="scroller" ref={scroller} onScroll={onScroll} onPointerDown={closeKeyboard} style={{ paddingBottom: `calc(${dockHeight + 16}px + var(--tabbar-space, 0px))` }}>
        <div className="conversation" id="conversation" ref={list}>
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
