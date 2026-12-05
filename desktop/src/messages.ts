// What a person does to single messages: reply to one (quoted in the next message), react with
// an emoji, delete one. Reactions and deletions are kept on this device only, by item key; the
// agent's own history is not changed.
import { useSyncExternalStore } from 'react'

const REACTIONS_KEY = 'circle.reactions'
const DELETED_KEY = 'circle.deleted'

export const REACTION_CHOICES = ['👍', '❤️', '😂', '😮', '🙏', '👎'] as const

/** The message the composer is replying to. */
export interface ReplyTarget {
  key: string
  /** Who wrote it: 'Circle' or '我'. */
  author: string
  text: string
}

interface State {
  reactions: Record<string, string>
  deleted: Set<string>
  reply: ReplyTarget | null
}

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // only for this session; harmless
  }
}

let state: State = {
  reactions: load<Record<string, string>>(REACTIONS_KEY, {}),
  deleted: new Set(load<string[]>(DELETED_KEY, [])),
  reply: null,
}
const listeners = new Set<() => void>()

function set(next: Partial<State>): void {
  state = { ...state, ...next }
  listeners.forEach(l => l())
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useReactions = (): Record<string, string> => useSyncExternalStore(subscribe, () => state.reactions)
export const useDeleted = (): Set<string> => useSyncExternalStore(subscribe, () => state.deleted)
export const useReply = (): ReplyTarget | null => useSyncExternalStore(subscribe, () => state.reply)

/** Sets the reaction, or takes it off when it is the one already there. */
export function toggleReaction(key: string, emoji: string): void {
  const reactions = { ...state.reactions }
  if (reactions[key] === emoji) delete reactions[key]
  else reactions[key] = emoji
  save(REACTIONS_KEY, reactions)
  set({ reactions })
}

export function deleteMessage(key: string): void {
  const deleted = new Set(state.deleted).add(key)
  save(DELETED_KEY, [...deleted])
  const reactions = { ...state.reactions }
  delete reactions[key]
  save(REACTIONS_KEY, reactions)
  set({ deleted, reactions, reply: state.reply?.key === key ? null : state.reply })
}

export function setReply(target: ReplyTarget | null): void {
  set({ reply: target })
  if (target) document.getElementById('input')?.focus()
}

// A reply travels inside the message text as a Markdown quote, so the agent reads what it answers
// to and every device draws it the same way:
//   > 回复 Circle：
//   > first quoted line
//   > …
//
//   the message itself
const QUOTE_LIMIT = 300
const QUOTE_HEAD = /^> 回复 (.{1,40})：\n((?:>(?: .*)?\n)*)\n/

export function withQuote(body: string, target: ReplyTarget | null): string {
  if (!target) return body
  let quoted = target.text.trim()
  if (quoted.length > QUOTE_LIMIT) quoted = `${quoted.slice(0, QUOTE_LIMIT)}…`
  const lines = quoted.split('\n').map(line => (line ? `> ${line}` : '>'))
  return `> 回复 ${target.author}：\n${lines.join('\n')}\n\n${body}`
}

/** Splits a sent message into the quote it replies to (if any) and its own text. */
export function splitQuote(text: string): { quote?: { author: string; text: string }; body: string } {
  const match = QUOTE_HEAD.exec(text)
  if (!match) return { body: text }
  const quoted = match[2]!
    .split('\n')
    .filter(Boolean)
    .map(line => line.replace(/^> ?/, ''))
    .join('\n')
  return { quote: { author: match[1]!, text: quoted }, body: text.slice(match[0].length) }
}

/** Plain text from Markdown, for a short preview of what is quoted. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // WKWebView without a user gesture, or no clipboard permission
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  }
}

/** "12月4日 21:19" — the time a message menu shows. */
export function menuTime(time: number): string {
  const d = new Date(time)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return `${sameYear ? '' : `${d.getFullYear()}年`}${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}
