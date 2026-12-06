// The small bar beside a message: reply, copy, react (the agent's messages), and a ⋯ menu with
// the time, copy, view source and delete. Shown on hover; on touch screens a long press shows it.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { copyText, deleteMessage, menuTime, REACTION_CHOICES, setReply, toggleReaction, useReactions, type ReplyTarget } from '../messages'
import { CloseIcon, CopyIcon, MoreIcon, ReplyIcon, SmileIcon, SourceIcon, TrashIcon } from '../icons'
import { useToast } from '../toasts'

type Popup = 'emoji' | 'more' | null

async function copyWithToast(text: string, toast: ReturnType<typeof useToast>): Promise<void> {
  if (await copyText(text)) toast('info', '已复制')
  else toast('error', '没能复制到剪贴板')
}

export function MessageActions({ itemKey, time, side, copy, source, reply, onDone }: {
  itemKey: string
  time: number
  side: 'user' | 'assistant'
  /** What 复制 puts on the clipboard. */
  copy: string
  /** The raw text, for 查看来源 (the agent's Markdown). */
  source?: string
  reply: ReplyTarget
  /** After an action: a long-pressed bar hides again. */
  onDone?: () => void
}) {
  const toast = useToast()
  const [popup, setPopup] = useState<Popup>(null)
  const [up, setUp] = useState(false)
  const [viewing, setViewing] = useState(false)
  const reactions = useReactions()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!popup) return
    const away = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setPopup(null)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPopup(null)
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', key)
    }
  }, [popup])

  const open = (which: Exclude<Popup, null>, button: HTMLElement) => {
    if (popup === which) return setPopup(null)
    // Near the bottom (under the composer) the popup opens upward.
    setUp(button.getBoundingClientRect().bottom > window.innerHeight - 280)
    setPopup(which)
  }
  const finish = () => {
    setPopup(null)
    onDone?.()
  }
  const doCopy = async () => {
    finish()
    await copyWithToast(copy, toast)
  }
  const doReply = () => {
    finish()
    setReply(reply)
  }

  return (
    <div ref={ref} className={`msg-actions ${side}${popup ? ' open' : ''}`}>
      {side === 'assistant' ? (
        <>
          <ActionButton label="回应" onClick={event => open('emoji', event.currentTarget)}>
            <SmileIcon />
          </ActionButton>
          <ActionButton label="回复" onClick={doReply}>
            <ReplyIcon />
          </ActionButton>
          <ActionButton label="更多" onClick={event => open('more', event.currentTarget)}>
            <MoreIcon />
          </ActionButton>
        </>
      ) : (
        // Mirrored beside the person's own bubble: 回复 sits nearest to it.
        <>
          <ActionButton label="更多" onClick={event => open('more', event.currentTarget)}>
            <MoreIcon />
          </ActionButton>
          <ActionButton label="复制" onClick={() => void doCopy()}>
            <CopyIcon />
          </ActionButton>
          <ActionButton label="回复" onClick={doReply}>
            <ReplyIcon />
          </ActionButton>
        </>
      )}

      {popup === 'emoji' && (
        <div className={`msg-popup emoji-picker${up ? ' up' : ''}`} role="menu">
          {REACTION_CHOICES.map(emoji => (
            <button
              key={emoji}
              type="button"
              role="menuitemradio"
              aria-checked={reactions[itemKey] === emoji}
              className={reactions[itemKey] === emoji ? 'chosen' : undefined}
              onClick={() => {
                toggleReaction(itemKey, emoji)
                finish()
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
      {popup === 'more' && (
        <div className={`msg-popup msg-menu${up ? ' up' : ''}`} role="menu">
          <div className="msg-menu-time">{menuTime(time)}</div>
          {side === 'assistant' && (
            <>
              <button type="button" role="menuitem" onClick={() => void doCopy()}>
                <CopyIcon />
                复制
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  finish()
                  setViewing(true)
                }}
              >
                <SourceIcon />
                查看来源
              </button>
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="danger"
            title="只从这台设备上删除，Circle 仍然记得这条消息"
            onClick={() => {
              finish()
              deleteMessage(itemKey)
            }}
          >
            <TrashIcon />
            删除
          </button>
        </div>
      )}
      {viewing && <SourceDialog text={source ?? copy} onClose={() => setViewing(false)} />}
    </div>
  )
}

function ActionButton({ label, onClick, children }: { label: string; onClick: (event: React.MouseEvent<HTMLButtonElement>) => void; children: ReactNode }) {
  return (
    <button type="button" className="icon msg-action" aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  )
}

/** The message as the agent wrote it: Markdown, unrendered. */
function SourceDialog({ text, onClose }: { text: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const toast = useToast()
  useEffect(() => {
    const dialog = ref.current!
    if (!dialog.open) dialog.showModal()
  }, [])
  return (
    <dialog ref={ref} className="source-dialog" aria-label="查看来源" onClose={onClose} onClick={event => event.target === event.currentTarget && onClose()}>
      <div className="source-head">
        <span>来源（Markdown）</span>
        <button type="button" className="icon" aria-label="关闭" title="关闭" onClick={onClose}>
          <CloseIcon size={16} />
        </button>
      </div>
      <pre className="source-text">{text}</pre>
      <div className="dialog-actions source-actions">
        <button
          type="button"
          className="primary"
          onClick={() => void copyWithToast(text, toast)}
        >
          复制全部
        </button>
      </div>
    </dialog>
  )
}

/** The emoji under a message the person reacted to; a click takes it off. */
export function ReactionBadge({ itemKey }: { itemKey: string }) {
  const emoji = useReactions()[itemKey]
  if (!emoji) return null
  return (
    <button type="button" className="reaction-badge" title="取消回应" aria-label={`取消回应 ${emoji}`} onClick={() => toggleReaction(itemKey, emoji)}>
      {emoji}
    </button>
  )
}

/**
 * Touch screens have no hover: a long press on a message shows its bar until the next tap
 * elsewhere. Returns props for the row and whether the bar is showing.
 */
export function useLongPress(): { active: boolean; hide: () => void; bind: Record<string, unknown> } {
  const [active, setActive] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const row = useRef<HTMLElement | null>(null)
  const start = useRef({ x: 0, y: 0 })
  useEffect(() => {
    if (!active) return
    const away = (event: PointerEvent) => {
      if (!row.current?.contains(event.target as Node)) setActive(false)
    }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [active])
  const cancel = () => window.clearTimeout(timer.current)
  return {
    active,
    hide: () => setActive(false),
    bind: {
      ref: (el: HTMLElement | null) => {
        row.current = el
      },
      onPointerDown: (event: React.PointerEvent) => {
        if (event.pointerType !== 'touch') return
        cancel()
        start.current = { x: event.clientX, y: event.clientY }
        timer.current = window.setTimeout(() => setActive(true), 450)
      },
      onPointerUp: cancel,
      onPointerMove: (event: React.PointerEvent) => {
        if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 8) cancel()
      },
      onPointerCancel: cancel,
    },
  }
}
