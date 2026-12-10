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
import { useDeleted } from '../messages'
import { reducedMotion, runSpring, type Spring } from '../spring'
import { CompactCommand, TimelineRow, type ItemContext } from './items'

const NEAR_BOTTOM = 120
/** How far above the bottom before the jump button shows. */
const FAR_FROM_BOTTOM = 400
/** The sent message's flight: quick, barely any overshoot. */
const SEND_SPRING: Spring = { duration: 0.5, bounce: 0.12 }

export function Conversation({ items, hide, ctx, running, compacting, follow, dock }: {
  items: TimelineItem[]
  /** An item shown elsewhere (the card the island holds). */
  hide?: string
  ctx: ItemContext
  running: boolean
  /** The conversation is being compacted (agent status), since when and for whom. */
  compacting?: { since: number; trigger: 'idle' | 'auto' | 'manual' }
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
  const deleted = useDeleted()
  const visible = items.filter(item => item.key !== hide && !deleted.has(item.key) && !(item.kind === 'tool' && (!verbose || item.name === 'ask_user_question')))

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
    const stage = el?.parentElement
    const row = list.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(item.key)}"]`)
    if (!launch || !el || !stage || !row || reducedMotion()) return
    flight.current?.()

    const bubble = row.querySelector<HTMLElement>('.bubble')
    const anchor = bubble ?? row
    const style = getComputedStyle(anchor)
    const padLeft = bubble ? parseFloat(style.paddingLeft) : 0
    const padTop = bubble ? parseFloat(style.paddingTop) : 0
    const radius = parseFloat(style.borderTopLeftRadius) || 0
    const from = { bg: rgba(launch.background), fg: rgba(launch.color) }
    const to = { bg: rgba(style.backgroundColor), fg: rgba(style.color) }
    // The bubble's background is drawn by `shape` while it flies: it starts as the whole composer
    // (in front of it: the box seems to lift off) and shrinks into the bubble.
    const shape = bubble ? document.createElement('div') : null
    if (shape) {
      shape.className = 'send-shape'
      stage.appendChild(shape)
    }
    // The list scrolls up under the message from where it was, but never more than the message's
    // own height (scrolled far up, it jumps most of the way first).
    const start = Math.max(el.scrollTop, el.scrollHeight - el.clientHeight - row.offsetHeight - 32)
    let tx = 0
    let ty = 0
    stick.current = true
    row.dataset.flying = ''
    const stop = runSpring(
      SEND_SPRING,
      p => {
        const q = 1 - p
        // The bottom is recomputed every frame: the dock shrinks back to one line meanwhile.
        const max = el.scrollHeight - el.clientHeight
        el.scrollTop = start + (max - start) * p
        const gap = max - el.scrollTop
        const rect = anchor.getBoundingClientRect()
        // Where the bubble is now without our transform, and where it will rest at the bottom.
        const left = rect.left - tx
        const top = rect.top - ty
        const restTop = top - gap
        tx = (launch.x - (left + padLeft)) * q
        ty = launch.y + (restTop + padTop - launch.y) * p - (top + padTop)
        if (p >= 1) return
        row.style.transform = `translate(${tx}px, ${ty}px)`
        if (!shape || !bubble) return
        const origin = stage.getBoundingClientRect()
        const box = launch.box
        const mix = (a: number, b: number) => a + (b - a) * p
        shape.style.left = `${mix(box.left, left) - origin.left}px`
        shape.style.top = `${mix(box.top, restTop) - origin.top}px`
        shape.style.width = `${Math.max(0, mix(box.width, rect.width))}px`
        shape.style.height = `${Math.max(0, mix(box.height, rect.height))}px`
        shape.style.borderRadius = `${Math.max(0, mix(box.radius, radius))}px`
        // Colours blend over the first part of the flight, so it reads as a bubble early on.
        const c = Math.min(1, Math.max(0, p / 0.6))
        shape.style.backgroundColor = blend(from.bg, to.bg, c)
        bubble.style.color = blend(from.fg, to.fg, c)
      },
      () => {
        row.style.transform = ''
        if (bubble) bubble.style.color = ''
        shape?.remove()
        delete row.dataset.flying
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
          {compacting && <Compacting since={compacting.since} manual={compacting.trigger === 'manual'} />}
        </div>
        {running && !compacting && (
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

/** While the conversation is compacted: one quiet line with the time so far. */
function Compacting({ since, manual }: { since: number; manual: boolean }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.round((now - since) / 1000))
  return (
    <>
      {manual && <CompactCommand />}
      <div className="row compacting" role="status">
        <span className="pulse">
          <i />
          <i />
          <i />
        </span>
        <span>正在压缩对话</span>
        <span className="compacting-time">{seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`}</span>
        <span className="compacting-hint">· 通常 1–2 分钟</span>
      </div>
    </>
  )
}

type RGBA = [number, number, number, number]

/** `rgb(…)` / `rgba(…)` as numbers; anything else counts as transparent. */
function rgba(css: string): RGBA {
  const n = css.match(/[\d.]+/g)?.map(Number) ?? []
  return n.length >= 3 ? [n[0], n[1], n[2], n[3] ?? 1] : [0, 0, 0, 0]
}

function blend(a: RGBA, b: RGBA, t: number): string {
  const m = (i: number) => a[i] + (b[i] - a[i]) * t
  return `rgba(${m(0)}, ${m(1)}, ${m(2)}, ${m(3)})`
}
