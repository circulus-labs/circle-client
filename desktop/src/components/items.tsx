// One component per timeline item kind. They only draw; answers go out through `onAnswer`.
import { useState } from 'react'
import type { BrowserCard as BrowserCardData, CredentialCard as CredentialCardData, MailItemKind, QuestionCard as QuestionCardData } from '@circle/client-core'
import type { Attachment, Binding, CardResponse, TimelineItem } from '../bridge'
import { SentAttachments } from '../attachments'
import { argsText, dueLabel, EMAIL_TOOLS, emailFields, markdown, noticeText, parseArgs, timeOf, toolLabel, toolSummary, type Args } from '../format'
import { CredentialDialog } from '../credentials'
import { ClockIcon, GlobeIcon, MailIcon, SparkIcon, VaultIcon } from '../icons'
import type { PanelId } from '../panels'
import { imeEnter } from '../ime'
import { plainText, splitQuote } from '../messages'
import { MessageActions, ReactionBadge, useLongPress } from './MessageActions'

type Item<K extends TimelineItem['kind']> = Extract<TimelineItem, { kind: K }>
type CardItem = Item<'card'>
type Answer = (cardId: string, response: CardResponse) => void

export interface ItemContext {
  binding: Binding | null
  connected: boolean
  onAnswer: Answer
  onView: (attachment: Attachment) => void
  /** Opens a sidebar panel, e.g. 目标 from a to-do that came due. */
  onOpenPanel: (id: PanelId) => void
}

export function TimelineRow({ item, ctx }: { item: TimelineItem; ctx: ItemContext }) {
  const title = timeOf(item.time)
  switch (item.kind) {
    case 'user':
      return <UserMessage item={item} ctx={ctx} title={title} />
    case 'assistant':
      return <AssistantMessage item={item} title={title} />
    case 'tool':
      // The card right after it is the visible form of these calls.
      // A subagent's own row (below) shows its work better than the call that started it.
      return HIDDEN_TOOLS.has(item.name) ? null : <ToolCall item={item} title={title} />
    case 'card':
      if (item.card.kind === 'approval') return <ApprovalCard item={item} ctx={ctx} title={title} />
      if (item.card.kind === 'credential') return <CredentialCard item={item} ctx={ctx} title={title} />
      if (item.card.kind === 'browser') return <BrowserCard item={item} ctx={ctx} title={title} />
      return <QuestionCard item={item} ctx={ctx} title={title} />
    case 'reminder':
      return (
        <button type="button" className="row reminder-due" data-task={item.reminder.task ? true : undefined} title={`${title} · 在${item.reminder.task ? '定时任务' : '目标'}里查看`} onClick={() => ctx.onOpenPanel(item.reminder.task ? 'tasks' : 'reminders')}>
          {item.reminder.task ? <SparkIcon /> : <ClockIcon />}
          <span>
            {item.reminder.task ? '定时任务开始：' : '提醒到点：'}
            <strong>{item.reminder.title}</strong>
            {item.reminder.dueAt !== undefined && <span className="muted"> · {dueLabel(item.reminder)}</span>}
          </span>
        </button>
      )
    case 'mail': {
      const [first, ...rest] = item.alerts
      const list = item.alerts.map(a => `${a.subject} — ${a.from}`).join('\n')
      const dated = item.alerts.flatMap(a => a.items ?? [])
      const pill = (
        <div className="row reminder-due mail-alert" title={`${title}\n${list}`}>
          <MailIcon />
          <span>
            新邮件值得看：<strong>{first?.subject ?? ''}</strong>
            {rest.length > 0 && <span className="muted"> 等 {item.alerts.length} 封</span>}
          </span>
        </div>
      )
      if (dated.length === 0) return pill
      return (
        <div className="mail-alert-group">
          {pill}
          <ul className="mail-items" aria-label="邮件里的日期">
            {dated.map((d, i) => (
              <li key={i} title={d.quote ? `邮件原文：${d.quote}` : undefined}>
                <span className="mail-item-kind">{MAIL_ITEM_LABEL[d.kind]}</span>
                <span className="mail-item-when">{dueLabel({ dueDate: d.date })}{d.time ? ` ${d.time}` : ''}</span>
                <span className="mail-item-title">
                  {d.title}
                  {d.amount ? ` · ${d.amount}` : ''}
                </span>
                {d.clashes?.length ? <span className="mail-item-clash">同一天还有：{d.clashes.join('、')}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      )
    }
    case 'subagent':
      return <Subagent item={item} title={title} />
    case 'compacted':
      return (
        <>
          {item.trigger === 'manual' && <CompactCommand />}
          <div className="row compact-note" title={title}>
            {compactedText(item.trigger, item.tokens)}
          </div>
        </>
      )
    case 'recap':
      return <Recap item={item} title={title} />
    case 'notice':
      return (
        <div className={`row notice ${item.level === 'info' ? '' : item.level === 'error' ? 'error' : 'warn'}`} title={title}>
          {noticeText(item)}
        </div>
      )
    default:
      return null
  }
}

/** The 回顾 plugin's report on the user's accounts, written while they were away. */
function Recap({ item, title }: { item: Item<'recap'>; title: string }) {
  return (
    <div className="row recap" title={title}>
      <div className="recap-head">
        <SparkIcon />
        <span className="recap-kind">回顾</span>
        <strong className="recap-title">{item.title}</strong>
      </div>
      <div className="markdown" dangerouslySetInnerHTML={{ __html: markdown(item.text) }} />
      {item.sources?.length ? <div className="recap-sources">看了：{item.sources.join('、')} · 只读</div> : null}
    </div>
  )
}

const MAIL_ITEM_LABEL: Record<MailItemKind, string> = { deadline: '截止', bill: '账单', renewal: '到期', appointment: '预约' }

const HIDDEN_TOOLS = new Set(['ask_user_question', 'secrets_request', 'subagent', 'subagent_fork'])

const SUBAGENT_STATUS: Record<Item<'subagent'>['status'], string> = {
  running: '后台进行中…',
  completed: '已完成',
  error: '出错了',
  aborted: '已中止',
  other: '已结束',
}

/** Work the agent sent to the background: the conversation goes on while it runs, and the agent reports when it ends. */
function Subagent({ item, title }: { item: Item<'subagent'>; title: string }) {
  const [open, setOpen] = useState(false)
  const minutes = item.endedAt ? Math.round((item.endedAt - item.time) / 60_000) : 0
  return (
    <div className="row subagent" data-status={item.status} title={title}>
      <button type="button" className="subagent-head" aria-expanded={item.summary ? open : undefined} disabled={!item.summary} onClick={() => setOpen(o => !o)}>
        <SparkIcon />
        <span className="subagent-desc">{item.description ?? '后台任务'}</span>
        <span className="subagent-status">
          {SUBAGENT_STATUS[item.status]}
          {item.endedAt && minutes > 0 ? ` · ${minutes} 分钟` : ''}
          {item.usage ? ` · ${tokenCount(item.usage.input + item.usage.output)} tokens` : ''}
        </span>
      </button>
      {open && item.summary && <div className="subagent-summary">{item.summary}</div>}
    </div>
  )
}

function UserMessage({ item, ctx, title }: { item: Item<'user'>; ctx: ItemContext; title: string }) {
  const fromElsewhere = item.deviceId && ctx.binding && item.deviceId !== ctx.binding.device.id
  const { quote, body } = splitQuote(item.text)
  const press = useLongPress()
  return (
    <div className={`row user message${item.pending ? ' pending' : ''}${press.active ? ' touched' : ''}`} title={title} data-key={item.key} {...press.bind}>
      {quote && (
        <div className="reply-quote" title={quote.text}>
          <span className="reply-quote-author">回复{quote.author === '我' ? '自己' : ` ${quote.author}`}</span>
          <span className="reply-quote-text">{quote.text}</span>
        </div>
      )}
      {item.attachments?.length ? <SentAttachments list={item.attachments} onView={ctx.onView} /> : null}
      {body && (
        <div className="bubble-line">
          {!item.pending && <MessageActions itemKey={item.key} time={item.time} side="user" copy={body} reply={{ key: item.key, author: '我', text: body }} onDone={press.hide} />}
          <div className="bubble">{body}</div>
        </div>
      )}
      {item.pending ? <div className="meta">{ctx.connected ? '发送中…' : '等连上后发送'}</div> : fromElsewhere ? <div className="meta">来自另一台设备</div> : null}
    </div>
  )
}

function AssistantMessage({ item, title }: { item: Item<'assistant'>; title: string }) {
  const press = useLongPress()
  return (
    <div className={`row assistant message${press.active ? ' touched' : ''}`} title={title} {...press.bind}>
      {item.reasoning && (
        <details className="reasoning">
          <summary>思考过程</summary>
          <div className="reasoning-text">{item.reasoning}</div>
        </details>
      )}
      <div className="markdown" dangerouslySetInnerHTML={{ __html: markdown(item.text) }} />
      {item.text.trim() && (
        <div className="msg-foot">
          <ReactionBadge itemKey={item.key} />
          {item.usage && <UsageNote usage={item.usage} what="这一轮" />}
          <MessageActions itemKey={item.key} time={item.time} side="assistant" copy={item.text} source={item.text} reply={{ key: item.key, author: 'Circle', text: plainText(item.text) }} onDone={press.hide} />
        </div>
      )}
    </div>
  )
}

const TOOL_STATE = { running: '', done: '✓', failed: '✕', stopped: '–' } as const

function ToolCall({ item, title }: { item: Item<'tool'>; title: string }) {
  const args = parseArgs(item.args)
  const failed = item.status === 'failed'
  return (
    <div className={`row tool ${item.status === 'running' ? 'running' : 'done'}${failed ? ' failed' : ''}`} title={title}>
      <details>
        <summary>
          <span className="tool-state">{TOOL_STATE[item.status]}</span>
          <span className="tool-name">{toolLabel(item.name)}</span>
          <span className="tool-summary">{toolSummary(item.name, args)}</span>
        </summary>
        <pre className="tool-args">{argsText(item.name, args)}</pre>
        {item.output !== undefined && <pre className="tool-result">{(item.output || '(无输出)') + (item.truncated ? '\n…（输出过长，已截断）' : '')}</pre>}
      </details>
    </div>
  )
}

function CardShell({ item, title, extraClass, binding, children }: { item: CardItem; title: string; extraClass?: string; binding: Binding | null; children: React.ReactNode }) {
  let badge: string | undefined
  if (item.status === 'answered') {
    const r = item.response?.action
    badge =
      r === 'cancel'
        ? '已跳过'
        : r === 'reject'
          ? '已拒绝'
          : r === 'allow'
            ? '已允许'
            : r === 'done'
              ? '已完成'
              : item.response?.action === 'provided'
              ? item.response.saved
                ? '已填写并保存'
                : '已填写（仅这次）'
              : '已回答'
    if (item.answeredBy && binding && item.answeredBy !== binding.device.id) badge += '（另一台设备）'
  } else if (item.status === 'canceled') badge = 'agent 不再等待'
  else if (item.status === 'aborted') badge = '已失效'
  return (
    <div className={`card ${item.status === 'open' ? 'pending' : item.status}${extraClass ? ` ${extraClass}` : ''}`}>
      <div className="card-head">
        <span className="card-title">{title}</span>
        {badge && <span className="card-badge">{badge}</span>}
      </div>
      {children}
    </div>
  )
}

function QuestionCard({ item, ctx, title }: { item: CardItem; ctx: ItemContext; title: string }) {
  // TimelineRow only routes question cards here.
  const card = item.card as QuestionCardData
  const live = item.status === 'open'
  const questions = card.questions
  const given = item.response?.action === 'answer' ? item.response.answers : []
  const [picks, setPicks] = useState<string[][]>(() => questions.map(() => []))
  const [customs, setCustoms] = useState<string[]>(() => questions.map(() => ''))
  const ready = (p = picks, c = customs) => questions.every((_, i) => p[i]!.length > 0 || c[i])
  const send = (p = picks, c = customs) =>
    ctx.onAnswer(card.id, {
      action: 'answer',
      answers: questions.map((q, i) => (c[i] ? { id: q.id, selected: p[i]!, custom: c[i] } : { id: q.id, selected: p[i]! })),
    })

  const pick = (index: number, label: string) => {
    const question = questions[index]!
    const current = picks[index]!
    const nextSet = question.multiSelect ? (current.includes(label) ? current.filter(l => l !== label) : [...current, label]) : [label]
    const next = picks.map((p, i) => (i === index ? nextSet : p))
    setPicks(next)
    // A single single-choice question answers on click.
    if (!question.multiSelect && questions.length === 1 && !customs[index]) send(next, customs)
  }

  return (
    <div className="row" title={title}>
      <CardShell item={item} title="需要你选择" binding={ctx.binding}>
        {questions.map((question, index) => {
          const previous = given.find(a => a.id === question.id)
          return (
            <div className="question" key={question.id}>
              {question.header && <div className="question-header">{question.header}</div>}
              <div className="question-text">{question.question}</div>
              {question.detail && <div className="question-detail">{question.detail}</div>}
              <div className="options">
                {(question.options ?? []).map(option => {
                  const selected = live ? picks[index]!.includes(option.label) : Boolean(previous?.selected?.includes(option.label))
                  return (
                    <button key={option.label} type="button" className={`option${selected ? ' selected' : ''}`} disabled={!live} onClick={() => pick(index, option.label)}>
                      <span className="option-label">{option.label}</span>
                      {option.description && <span className="option-description">{option.description}</span>}
                    </button>
                  )
                })}
              </div>
              {live ? (
                <input
                  className="custom"
                  placeholder={question.options?.length ? '或者输入别的回答…' : '输入你的回答…'}
                  value={customs[index]}
                  onChange={event => setCustoms(customs.map((c, i) => (i === index ? event.target.value : c)))}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && !imeEnter(event.nativeEvent) && ready()) send()
                  }}
                />
              ) : (
                previous?.custom && <div className="custom-answer">回答：{previous.custom}</div>
              )}
            </div>
          )
        })}
        {live && (
          <div className="card-actions">
            <button type="button" className="ghost" onClick={() => ctx.onAnswer(card.id, { action: 'cancel' })}>
              跳过
            </button>
            <button type="button" className="primary" disabled={!ready()} onClick={() => send()}>
              提交
            </button>
          </div>
        )}
      </CardShell>
    </div>
  )
}

/** The email an approval card asks about, laid out like an email. */
function EmailPreview({ args }: { args: Args }) {
  return (
    <div className="email-preview">
      <dl>
        {emailFields(args).map(([k, v]) => [<dt key={`${k}-t`}>{k}</dt>, <dd key={`${k}-d`}>{v}</dd>])}
      </dl>
      <pre className="email-body">{args.body || '（正文为空）'}</pre>
    </div>
  )
}

const ALLOW_LABELS: Record<string, string> = { gmail_send: '发送', gmail_draft: '存草稿', gmail_trash: '删除' }

function ApprovalCard({ item, ctx, title }: { item: CardItem; ctx: ItemContext; title: string }) {
  const card = item.card
  if (card.kind !== 'approval') return null
  const tool = card.toolName
  const args = parseArgs(card.args)
  // Circle's connector tools ask in plain words ("移到垃圾箱：「…」"); Auto review's reasons are English.
  const ownReason = Boolean(tool?.startsWith('gmail_') && card.reason && !card.reason.startsWith('Auto review'))
  return (
    <div className="row" title={title}>
      <CardShell item={item} title="需要你批准" extraClass="approval" binding={ctx.binding}>
        <div className="approval-tool">{toolLabel(tool)}</div>
        {EMAIL_TOOLS.has(tool) && card.args ? (
          <EmailPreview args={args} />
        ) : ownReason ? (
          <div className="approval-summary">{card.reason}</div>
        ) : card.args ? (
          <pre className="tool-args approval-args">{argsText(tool, args)}</pre>
        ) : null}
        {card.reason && !ownReason && <div className="approval-reason">{card.reason}</div>}
        {item.status === 'open' && (
          <div className="card-actions">
            <button type="button" className="ghost" onClick={() => ctx.onAnswer(card.id, { action: 'reject' })}>
              拒绝
            </button>
            <button type="button" className="primary" onClick={() => ctx.onAnswer(card.id, { action: 'allow' })}>
              {ALLOW_LABELS[tool] ?? '允许这一次'}
            </button>
          </div>
        )}
      </CardShell>
    </div>
  )
}

/** The agent needs a login the user has not saved: 填写 opens a dialog; the login never enters the conversation. */
/** The agent hands its browser to the user for something only they can do (a captcha, a phone check). */
function BrowserCard({ item, ctx, title }: { item: CardItem; ctx: ItemContext; title: string }) {
  const card = item.card as BrowserCardData
  let host: string | undefined
  try {
    host = card.url ? new URL(card.url).host : undefined
  } catch {
    host = undefined
  }
  return (
    <div className="row" title={title}>
      <CardShell item={item} title="需要你在浏览器里操作" extraClass="credential" binding={ctx.binding}>
        <div className="credential-summary">
          <span className="vault-tile">
            <GlobeIcon />
          </span>
          <div className="credential-text">
            <div className="credential-name">{card.reason}</div>
            {host && <div className="credential-site">{host}</div>}
          </div>
        </div>
        {item.status === 'open' && (
          <>
            <div className="approval-reason">打开浏览器，点击画面接管；做完后点「完成」或「交还给 Circle」，它会接着做。</div>
            <div className="card-actions">
              <button type="button" className="ghost" onClick={() => ctx.onAnswer(card.id, { action: 'cancel' })}>
                跳过
              </button>
              <button type="button" className="ghost" disabled={!ctx.connected} onClick={() => ctx.onOpenPanel('browser')}>
                打开浏览器
              </button>
              <button type="button" className="primary" disabled={!ctx.connected} onClick={() => ctx.onAnswer(card.id, { action: 'done' })}>
                完成
              </button>
            </div>
          </>
        )}
      </CardShell>
    </div>
  )
}

function CredentialCard({ item, ctx, title }: { item: CardItem; ctx: ItemContext; title: string }) {
  const card = item.card as CredentialCardData
  const [filling, setFilling] = useState(false)
  const host = new URL(card.origin).host
  return (
    <div className="row" title={title}>
      <CardShell item={item} title="需要登录信息" extraClass="credential" binding={ctx.binding}>
        <div className="credential-summary">
          <span className="vault-tile">
            <VaultIcon />
          </span>
          <div className="credential-text">
            <div className="credential-name">{card.name ?? host}</div>
            <div className="credential-site">登录 {host}</div>
          </div>
        </div>
        {card.reason && <div className="approval-reason">{card.reason}</div>}
        {item.status === 'open' && (
          <div className="card-actions">
            <button type="button" className="ghost" onClick={() => ctx.onAnswer(card.id, { action: 'cancel' })}>
              跳过
            </button>
            <button type="button" className="primary" disabled={!ctx.connected} onClick={() => setFilling(true)}>
              填写
            </button>
          </div>
        )}
      </CardShell>
      {filling && item.status === 'open' && <CredentialDialog card={card} onClose={() => setFilling(false)} />}
    </div>
  )
}

/** The user's /compact, as they typed it. */
export function CompactCommand() {
  return (
    <div className="row compact-command">
      <span>
        <i>/</i>compact
      </span>
    </div>
  )
}

/** "820" / "297.9K" / "1.24M". */
export const tokenCount = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n))

function compactedText(trigger: 'idle' | 'auto' | 'manual', tokens?: number): string {
  const from = tokens ? ` · 原来 ${tokenCount(tokens)} tokens` : ''
  if (trigger === 'idle') return `你不在时压缩了对话${from}`
  if (trigger === 'auto') return `对话太长，已自动压缩${from}`
  return `已压缩对话${from}`
}

type Usage = NonNullable<Item<'assistant'>['usage']>

/** What a run of model calls used: input (and how much of it the cache served), output, calls. */
export function usageText(u: Usage): string {
  const cache = u.input > 0 ? Math.round((u.cached / u.input) * 100) : 0
  return `输入 ${tokenCount(u.input)} · 缓存 ${cache}% · 输出 ${tokenCount(u.output)} · ${u.calls} 次调用`
}

function UsageNote({ usage, what }: { usage: Usage; what: string }) {
  const n = (v: number) => v.toLocaleString('zh-CN')
  const detail = [
    `${what}调用模型 ${usage.calls} 次`,
    `送进模型 ${n(usage.input)} tokens，其中 ${n(usage.cached)} 命中缓存、${n(usage.input - usage.cached)} 按原价`,
    `模型写了 ${n(usage.output)} tokens（含思考）`,
    `现在的上下文约 ${n(usage.context)} tokens`,
  ].join('\n')
  return (
    <span className="usage-note" title={detail}>
      {usageText(usage)}
    </span>
  )
}
