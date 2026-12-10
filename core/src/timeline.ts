// Folds the gateway's conversation events into what a client draws: one item per message,
// one per tool call (start and end merged), one per card (open → closed), one per background
// subagent (started → finished), plus notices and reminders that came due.
// Serializable, so platforms can cache it and redraw instantly on the next start.
import type { Attachment, Card, CardResponse, ConversationEvent, MailAlert, NoticeCode, Reminder, TokenUsage } from '@circle/protocol'

export type TimelineItem =
  | {
      key: string
      kind: 'user'
      time: number
      text: string
      clientId: string
      deviceId?: string
      attachments?: Attachment[]
      /** Sent from this device and not yet recorded by the gateway. */
      pending?: boolean
    }
  /** `usage`: on the turn's last reply, what the whole turn's model calls used. */
  | { key: string; kind: 'assistant'; time: number; text: string; reasoning?: string; usage?: TokenUsage }
  | {
      key: string
      kind: 'tool'
      time: number
      toolCallId: string
      name: string
      /** Raw JSON arguments, as the model wrote them. */
      args: string
      status: 'running' | 'done' | 'failed' | 'stopped'
      output?: string
      truncated?: boolean
    }
  | {
      key: string
      kind: 'card'
      time: number
      card: Card
      status: 'open' | 'answered' | 'canceled' | 'aborted'
      response?: CardResponse
      answeredBy?: string
    }
  /** The mail watch found mail worth a look (the agent's own message about it follows). */
  | { key: string; kind: 'mail'; time: number; connector: string; alerts: MailAlert[] }
  /** A timed reminder came due (the agent's own message about it follows). */
  | { key: string; kind: 'reminder'; time: number; reminder: Reminder }
  /** A subagent the agent sent off to work in the background; the conversation goes on meanwhile. */
  | {
      key: string
      kind: 'subagent'
      time: number
      id: string
      description?: string
      status: 'running' | 'completed' | 'error' | 'aborted' | 'other'
      /** The start of its final answer. */
      summary?: string
      endedAt?: number
      usage?: TokenUsage
    }
  /** The conversation was compacted: older turns were folded into a summary (drawn as a torn-receipt line). */
  | { key: string; kind: 'compacted'; time: number; trigger: 'idle' | 'auto' | 'manual'; items?: number; tokens?: number }
  /** The 回顾 plugin's recap of the user's connected accounts, written while they were away. */
  | { key: string; kind: 'recap'; time: number; title: string; text: string; sources?: string[] }
  | {
      key: string
      kind: 'notice'
      time: number
      level: 'info' | 'warning' | 'error'
      text: string
      code?: NoticeCode | 'turn_failed' | 'turn_aborted' | 'turn_max_tokens'
      data?: Record<string, string | number>
    }

export interface TimelineSnapshot {
  version: 1
  /** Highest event seq folded in. */
  cursor: number
  items: TimelineItem[]
}

const MAX_ITEMS = 2000

export class Timeline {
  private items: TimelineItem[] = []
  private readonly index = new Map<string, TimelineItem>()
  private cursorSeq = 0

  constructor(snapshot?: TimelineSnapshot) {
    if (snapshot?.version === 1) {
      this.cursorSeq = snapshot.cursor
      for (const item of snapshot.items) this.push(item)
    }
  }

  get cursor(): number {
    return this.cursorSeq
  }

  list(): TimelineItem[] {
    return this.items
  }

  get(key: string): TimelineItem | undefined {
    return this.index.get(key)
  }

  snapshot(): TimelineSnapshot {
    return { version: 1, cursor: this.cursorSeq, items: this.items.slice(-MAX_ITEMS) }
  }

  /** Drops everything (server reset, or a replay that does not connect to what we have). */
  clear(): void {
    this.items = []
    this.index.clear()
    this.cursorSeq = 0
  }

  /** A message typed on this device, shown before the gateway confirms it. */
  addPending(clientId: string, text: string, time: number, attachments: Attachment[] = []): TimelineItem {
    const item: TimelineItem = { key: `user:${clientId}`, kind: 'user', time, text, clientId, ...(attachments.length > 0 ? { attachments } : {}), pending: true }
    this.push(item)
    return item
  }

  /** Folds one event in; returns the items that changed (empty for duplicates). */
  apply(event: ConversationEvent): TimelineItem[] {
    if (event.seq <= this.cursorSeq) return []
    this.cursorSeq = event.seq
    const time = event.time
    switch (event.kind) {
      case 'user_message': {
        const key = `user:${event.clientId}`
        const existing = this.index.get(key)
        if (existing && existing.kind === 'user') {
          delete existing.pending
          existing.deviceId = event.deviceId
          existing.time = time
          if (event.attachments) existing.attachments = event.attachments
          return [existing]
        }
        return [
          this.push({ key, kind: 'user', time, text: event.text, clientId: event.clientId, deviceId: event.deviceId, ...(event.attachments ? { attachments: event.attachments } : {}) }),
        ]
      }
      case 'assistant_message':
        return [this.push({ key: `e:${event.seq}`, kind: 'assistant', time, text: event.text, ...(event.reasoning ? { reasoning: event.reasoning } : {}) })]
      case 'tool_start':
        return [this.push({ key: `tool:${event.toolCallId}`, kind: 'tool', time, toolCallId: event.toolCallId, name: event.name, args: event.args, status: 'running' })]
      case 'tool_end': {
        const key = `tool:${event.toolCallId}`
        let item = this.index.get(key)
        if (!item || item.kind !== 'tool') {
          item = this.push({ key, kind: 'tool', time, toolCallId: event.toolCallId, name: event.name, args: '', status: 'running' })
        }
        if (item.kind !== 'tool') return []
        item.status = event.isError ? 'failed' : 'done'
        if (event.output !== undefined) item.output = event.output
        if (event.truncated) item.truncated = true
        return [item]
      }
      case 'turn_end': {
        const changed: TimelineItem[] = []
        if (event.usage) {
          // The turn's last reply carries its usage (none if the turn wrote no text).
          for (let i = this.items.length - 1; i >= 0; i--) {
            const item = this.items[i]!
            if (item.kind === 'user') break
            if (item.kind === 'assistant') {
              item.usage = event.usage
              changed.push(item)
              break
            }
          }
        }
        if (event.outcome !== 'completed') {
          // Tools still marked running belonged to the turn that just ended.
          for (const item of this.items) {
            if (item.kind === 'tool' && item.status === 'running') {
              item.status = 'stopped'
              changed.push(item)
            }
          }
        }
        if (event.outcome === 'error') {
          changed.push(
            this.push({
              key: `e:${event.seq}`,
              kind: 'notice',
              time,
              level: 'error',
              code: 'turn_failed',
              text: `${event.error?.code ?? 'ERROR'}: ${event.error?.message ?? ''}`,
              data: { code: event.error?.code ?? 'ERROR', message: event.error?.message ?? '' },
            }),
          )
        } else if (event.outcome === 'aborted') {
          changed.push(this.push({ key: `e:${event.seq}`, kind: 'notice', time, level: 'info', code: 'turn_aborted', text: 'Stopped.' }))
        } else if (event.outcome === 'max-tokens') {
          changed.push(this.push({ key: `e:${event.seq}`, kind: 'notice', time, level: 'warning', code: 'turn_max_tokens', text: 'The reply hit the output limit.' }))
        }
        return changed
      }
      case 'card':
        return [this.push({ key: `card:${event.card.id}`, kind: 'card', time, card: event.card, status: 'open' })]
      case 'card_closed': {
        const item = this.index.get(`card:${event.cardId}`)
        if (!item || item.kind !== 'card') return []
        item.status = event.reason
        if (event.response) item.response = event.response
        if (event.deviceId) item.answeredBy = event.deviceId
        return [item]
      }
      case 'reminder_due':
        return [this.push({ key: `e:${event.seq}`, kind: 'reminder', time, reminder: event.reminder })]
      case 'mail_alert':
        return [this.push({ key: `e:${event.seq}`, kind: 'mail', time, connector: event.connector, alerts: event.alerts })]
      case 'subagent_started':
        return [this.push({ key: `subagent:${event.id}`, kind: 'subagent', time, id: event.id, ...(event.description ? { description: event.description } : {}), status: 'running' })]
      case 'subagent_finished': {
        const existing = this.index.get(`subagent:${event.id}`)
        const item: TimelineItem =
          existing?.kind === 'subagent'
            ? existing
            : this.push({ key: `subagent:${event.id}`, kind: 'subagent', time, id: event.id, status: 'running' })
        if (item.kind !== 'subagent') return []
        item.status = event.outcome
        item.endedAt = time
        if (event.description && !item.description) item.description = event.description
        if (event.summary) item.summary = event.summary
        if (event.usage) item.usage = event.usage
        return [item]
      }
      case 'compacted':
        return [
          this.push({
            key: `e:${event.seq}`,
            kind: 'compacted',
            time,
            trigger: event.trigger,
            ...(event.items !== undefined ? { items: event.items } : {}),
            ...(event.tokens !== undefined ? { tokens: event.tokens } : {}),
          }),
        ]
      case 'recap':
        return [this.push({ key: `e:${event.seq}`, kind: 'recap', time, title: event.title, text: event.text, ...(event.sources?.length ? { sources: event.sources } : {}) })]
      case 'notice':
        return [
          this.push({
            key: `e:${event.seq}`,
            kind: 'notice',
            time,
            level: event.level,
            text: event.text,
            ...(event.code ? { code: event.code } : {}),
            ...(event.data ? { data: event.data } : {}),
          }),
        ]
      default:
        return []
    }
  }

  /** Cards the gateway still waits on, from `ready.pendingCards`; anything else open is stale. */
  syncOpenCards(pending: Card[]): TimelineItem[] {
    const open = new Set(pending.map(c => c.id))
    const changed: TimelineItem[] = []
    for (const card of pending) {
      if (!this.index.has(`card:${card.id}`)) changed.push(this.push({ key: `card:${card.id}`, kind: 'card', time: card.createdAt, card, status: 'open' }))
    }
    for (const item of this.items) {
      if (item.kind === 'card' && item.status === 'open' && !open.has(item.card.id)) {
        item.status = 'aborted'
        changed.push(item)
      }
    }
    return changed
  }

  private push(item: TimelineItem): TimelineItem {
    const existing = this.index.get(item.key)
    if (existing) {
      Object.assign(existing, item)
      return existing
    }
    this.items.push(item)
    this.index.set(item.key, item)
    if (this.items.length > MAX_ITEMS * 1.5) {
      for (const dropped of this.items.splice(0, this.items.length - MAX_ITEMS)) this.index.delete(dropped.key)
    }
    return item
  }
}
