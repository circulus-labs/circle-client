// The island: Circle's mark itself, floating at the top centre in place of a top bar. The mark is
// a disc drawn only by its rim (light upper left, shadow lower right), so any shape drawn that way
// reads as the mark: the island stretches the disc and keeps the rim. It changes shape with what
// the agent is doing, moving between shapes on a spring (spring.ts):
//
// - a circle while nothing happens; how bright it is says whether the agent can be reached;
// - a capsule with a few words while the agent works, or when something waits for you;
// - a rounded rectangle holding a card that needs an answer (a choice, an approval, a login),
//   answered right there. 收起 folds it back into a capsule; the card then shows in the conversation.
//
// Tapping the circle or capsule: reconnects while the connection is down, opens a folded card,
// otherwise opens or closes the agent's browser preview (where the server has a browser).
import { useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react'
import type { ConnectionStatus, TimelineItem } from '../bridge'
import { useSpringBox, type Box } from '../spring'
import { CredentialForm } from '../credentials'
import { TimelineRow, type ItemContext } from './items'

type CardItem = Extract<TimelineItem, { kind: 'card' }>

/** How the connection looks: bright when the agent answers, dim while it cannot. */
type Link = 'online' | 'waking' | 'degraded' | 'offline' | 'error'

function linkOf(status: ConnectionStatus): { link: Link; label: string } {
  switch (status.phase) {
    case 'connected': {
      const agent = status.agent.state
      if (agent === 'idle' || agent === 'running') return { link: 'online', label: '在线' }
      if (agent === 'starting' || agent === 'restarting') return { link: 'waking', label: agent === 'starting' ? 'agent 启动中…' : 'agent 重启中…' }
      return { link: 'degraded', label: agent === 'offline' ? 'agent 离线' : `agent 不可用${status.agent.detail ? `：${status.agent.detail}` : ''}` }
    }
    case 'reconnecting':
      return { link: 'offline', label: `${status.detail ?? '连接断开'}，点按立即重连` }
    case 'needs-attention':
      return { link: 'error', label: status.detail ?? '需要处理' }
    default:
      return { link: 'offline', label: '连接中…' }
  }
}

const CARD_TITLE = { approval: '需要你批准', credential: '需要登录信息', question: '需要你选择', browser: '需要你操作浏览器' } as const

export interface IslandBrowser {
  open: boolean
  onToggle: () => void
  triggerRef: Ref<HTMLButtonElement>
}

export function Island({
  status,
  running,
  step,
  cards,
  ctx,
  browser,
  onReconnect,
  onCardShown,
}: {
  status: ConnectionStatus
  running: boolean
  /** The name of the step the agent is on (a tool call), while it works. */
  step?: string
  /** Open cards, oldest first. */
  cards: CardItem[]
  ctx: ItemContext
  browser?: IslandBrowser
  onReconnect: () => void
  /** The card the island holds (so the conversation leaves it out), or undefined. */
  onCardShown: (key: string | undefined) => void
}) {
  const { link, label: linkLabel } = linkOf(status)
  // Cards folded with 收起 stay folded; a new card opens the island again.
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  const card = cards.find(c => !folded.has(c.key))
  const waiting = cards.length > 0
  // Subagents working in the background while the conversation is free.
  const background = status.phase === 'connected' ? (status.agent.background?.length ?? 0) : 0

  const mode: 'card' | 'capsule' | 'circle' = card ? 'card' : running || waiting || link === 'error' || background > 0 ? 'capsule' : 'circle'
  const words = waiting
    ? cards.length > 1
      ? `${cards.length} 项等你处理`
      : CARD_TITLE[cards[0]!.card.kind]
    : link === 'error'
      ? linkLabel
      : !running && background > 0
        ? `后台 ${background} 项任务进行中`
        : (step ?? '正在处理')

  useEffect(() => onCardShown(card?.key), [card?.key, onCardShown])
  // Forget folded cards once they are answered.
  useEffect(() => {
    setFolded(prev => {
      const open = new Set(cards.map(c => c.key))
      const next = new Set([...prev].filter(key => open.has(key)))
      return next.size === prev.size ? prev : next
    })
  }, [cards])

  // The box follows the content's natural size on a spring.
  const shell = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [target, setTarget] = useState<Box | null>(null)
  useLayoutEffect(() => {
    const el = content.current
    if (!el) return
    const measure = () => {
      const w = el.offsetWidth
      const h = el.offsetHeight
      setTarget(t => {
        const r = mode === 'card' ? 26 : h / 2
        return t && t.w === w && t.h === h && t.r === r ? t : { w, h, r }
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [mode, card?.key])
  useSpringBox(shell, target)

  const fold = () => card && setFolded(prev => new Set(prev).add(card.key))
  const unfold = () => setFolded(new Set())

  const compactAction = link === 'offline' && status.phase === 'reconnecting' ? onReconnect : waiting ? unfold : browser?.onToggle
  const compactLabel =
    link === 'offline' && status.phase === 'reconnecting'
      ? linkLabel
      : waiting
        ? `${words}，点按展开`
        : browser
          ? `Circle ${running ? words : linkLabel}，${browser.open ? '关闭' : '打开'}浏览器预览`
          : `Circle ${running ? words : linkLabel}`

  // The island is the mark itself (see .island in app.css): only the capsule has words in it.
  // Keyed by the words, so each new step fades in while the capsule resizes to it.
  const mark = mode === 'capsule' ? <span className="island-words" key={words}>{words}</span> : null

  return (
    <div
      className="island"
      ref={shell}
      data-mode={mode}
      data-link={link}
      // Waiting for you is not working: no sweep then.
      data-running={running && !waiting}
      data-background={(!running && !waiting && background > 0) || undefined}
      onKeyDown={event => {
        if (event.key === 'Escape' && mode === 'card') fold()
      }}
    >
      <div className="island-content" ref={content} key={mode === 'card' ? `card:${card!.key}` : mode}>
        {mode === 'card' ? (
          <div className="island-card" role="region" aria-label={CARD_TITLE[card!.card.kind]}>
            <div className="island-card-head">
              <span className="island-card-count">{cards.length > 1 ? `还有 ${cards.length - 1} 项` : ''}</span>
              <button type="button" className="ghost small" onClick={fold}>
                收起
              </button>
            </div>
            {card!.card.kind === 'credential' ? (
              // Typed right here; 跳过 answers the card as skipped. The island folds away once the
              // card is answered (it is no longer open).
              <CredentialForm card={card!.card} focus="none" cancelLabel="跳过" onDone={() => {}} onCancel={() => ctx.onAnswer(card!.card.id, { action: 'cancel' })} />
            ) : (
              <TimelineRow item={card!} ctx={ctx} />
            )}
          </div>
        ) : compactAction ? (
          <button
            type="button"
            className="island-mark"
            ref={!waiting && browser ? browser.triggerRef : undefined}
            aria-label={compactLabel}
            title={compactLabel}
            aria-expanded={!waiting && browser ? browser.open : undefined}
            aria-controls={!waiting && browser?.open ? 'chat-browser-preview' : undefined}
            onClick={compactAction}
          >
            {mark}
          </button>
        ) : (
          <div className="island-mark" role="status" aria-label={compactLabel} title={compactLabel}>
            {mark}
          </div>
        )}
      </div>
    </div>
  )
}
