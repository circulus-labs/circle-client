// The one conversation, oldest first. Stays pinned to the bottom while you are near it, and
// jumps there for your own messages and new cards (`follow` changes).
import { useLayoutEffect, useRef } from 'react'
import type { TimelineItem } from '../bridge'
import { Logo } from '../icons'
import { TimelineRow, type ItemContext } from './items'

const NEAR_BOTTOM = 120

export function Conversation({ items, ctx, running, follow }: { items: TimelineItem[]; ctx: ItemContext; running: boolean; follow: number }) {
  const scroller = useRef<HTMLElement>(null)
  const stick = useRef(true)

  const toBottom = () => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }
  useLayoutEffect(() => {
    if (stick.current) toBottom()
  }, [items])
  useLayoutEffect(toBottom, [follow])
  useLayoutEffect(() => {
    if (running) toBottom()
  }, [running])

  const visible = items.filter(item => !(item.kind === 'tool' && item.name === 'ask_user_question'))
  return (
    <main
      id="scroller"
      ref={scroller}
      onScroll={() => {
        const el = scroller.current!
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM
      }}
    >
      <div className="conversation" id="conversation">
        {visible.length === 0 && (
          <div className="empty" id="empty">
            <Logo className="empty-logo" />
            <p>这是你和 Circle 的那条对话。</p>
            <p className="muted">它会一直延续；需要你做决定时会弹出卡片。</p>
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
  )
}
