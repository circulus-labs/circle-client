// The 目标 panel: the user's own to-dos, the same list the agent reads and writes. Shaped like
// Apple's Reminders: a round check per item, a due day or time under the title, grouped into
// overdue / today / tomorrow / later / no date, completed ones folded away at the bottom. At a
// to-do's time Circle reminds the user; timed ones can repeat.
//
// Changes apply at once and roll back if the server refuses (see CircleClient.updateReminder).
// A just-ticked item stays in place for a moment before it moves to 已完成, so a mis-click is
// easy to undo.
//
// Reminders with a task are the agent's own work, not the user's: they are in 定时任务 (Tasks.tsx).
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { api, cleanError, type Reminder, type ReminderInput, type ReminderRepeat } from '../bridge'
import { clockOf, dayKey, daysFromToday, dueLabel, isOverdue } from '../format'
import { CalendarIcon, CheckIcon, ChevronIcon, ClockIcon, PlusIcon, RepeatIcon, TrashIcon } from '../icons'
import { useToast } from '../toasts'
import { imeEnter } from '../ime'

/** How long a ticked item stays where it was. */
const SETTLE_MS = 1500

export const REPEAT_LABELS: Record<ReminderRepeat, string> = { daily: '每天', weekdays: '工作日', weekly: '每周', monthly: '每月' }

/** Re-renders every minute so "today", "overdue" and times stay right. */
export function useMinute(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

interface Group {
  id: string
  title: string
  items: Reminder[]
  tone?: 'danger'
}

/** Sort key for open reminders: the moment they are due (a day counts as its start). */
const dueKey = (r: Reminder): number => {
  if (r.dueAt !== undefined) return r.dueAt
  if (r.dueDate) {
    const [y, m, d] = r.dueDate.split('-').map(Number)
    return new Date(y!, m! - 1, d!).getTime()
  }
  return Number.POSITIVE_INFINITY
}

function group(reminders: Reminder[], settling: Set<string>, now: Date): { groups: Group[]; done: Reminder[] } {
  const open = reminders.filter(r => !r.completed || settling.has(r.id))
  const done = reminders.filter(r => r.completed && !settling.has(r.id)).sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))
  const buckets: Record<string, Reminder[]> = { overdue: [], today: [], tomorrow: [], later: [], undated: [] }
  for (const r of open) {
    const day = r.dueAt !== undefined ? dayKey(new Date(r.dueAt)) : r.dueDate
    if (!day) buckets.undated!.push(r)
    else if (isOverdue(r, now) && !settling.has(r.id)) buckets.overdue!.push(r)
    else {
      const diff = daysFromToday(day, now)
      buckets[diff <= 0 ? 'today' : diff === 1 ? 'tomorrow' : 'later']!.push(r)
    }
  }
  for (const key of ['overdue', 'today', 'tomorrow', 'later'] as const) buckets[key]!.sort((a, b) => dueKey(a) - dueKey(b) || a.createdAt - b.createdAt)
  buckets.undated!.sort((a, b) => a.createdAt - b.createdAt)
  const groups: Group[] = [
    { id: 'overdue', title: '已过期', items: buckets.overdue!, tone: 'danger' },
    { id: 'today', title: '今天', items: buckets.today! },
    { id: 'tomorrow', title: '明天', items: buckets.tomorrow! },
    { id: 'later', title: '以后', items: buckets.later! },
    { id: 'undated', title: '没有日期', items: buckets.undated! },
  ]
  return { groups: groups.filter(g => g.items.length > 0), done }
}

export function Reminders({ reminders: all, connected }: { reminders: Reminder[]; connected: boolean }) {
  const toast = useToast()
  const reminders = useMemo(() => all.filter(r => !r.task), [all])
  const now = useMinute()
  const [editing, setEditing] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)
  const [settling, setSettling] = useState<Set<string>>(() => new Set())
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  useEffect(() => () => timers.current.forEach(clearTimeout), [])

  const { groups, done } = useMemo(() => group(reminders, settling, now), [reminders, settling, now])
  const openCount = reminders.filter(r => !r.completed).length

  const run = async (work: () => Promise<unknown>) => {
    try {
      await work()
      return true
    } catch (error) {
      toast('error', connected ? cleanError(error) : '没连上服务器，改动没有保存。')
      return false
    }
  }

  const toggle = (r: Reminder) => {
    const completing = !r.completed
    clearTimeout(timers.current.get(r.id))
    if (completing) {
      setSettling(s => new Set(s).add(r.id))
      timers.current.set(
        r.id,
        setTimeout(() => {
          timers.current.delete(r.id)
          setSettling(s => {
            const next = new Set(s)
            next.delete(r.id)
            return next
          })
        }, SETTLE_MS),
      )
    }
    void run(() => api.updateReminder(r.id, { completed: completing }))
  }

  return (
    <div className="panel reminders">
      <div className="panel-scroll">
        <div className="panel-body">
          <header className="panel-head">
            <h1>目标</h1>
            {openCount > 0 && <span className="panel-count">{openCount} 项未完成</span>}
          </header>

          {!connected && <p className="rem-offline">没连上服务器：现在只能查看，连上后才能修改。</p>}

          <NewReminder disabled={!connected} onAdd={input => run(() => api.createReminder(input))} />

          {groups.length === 0 && done.length === 0 && (
            <div className="rem-empty">
              <p>还没有目标。</p>
              <p className="muted">在上面记下你要做的事，或者直接跟 Circle 说：“明天下午三点提醒我交作业”。设了时间的，到点 Circle 会提醒你。</p>
            </div>
          )}
          {groups.length === 0 && done.length > 0 && <p className="rem-all-done muted">都完成了。</p>}

          {groups.map(g => (
            <section key={g.id} className="rem-group" data-tone={g.tone}>
              <h2>{g.title}</h2>
              <ul>
                {g.items.map(r => (
                  <ReminderRow
                    key={r.id}
                    reminder={r}
                    now={now}
                    editing={editing === r.id}
                    disabled={!connected}
                    onToggle={() => toggle(r)}
                    onEdit={() => setEditing(r.id)}
                    onClose={() => setEditing(null)}
                    onSave={patch => run(() => api.updateReminder(r.id, patch))}
                    onDelete={() => run(() => api.deleteReminder(r.id))}
                  />
                ))}
              </ul>
            </section>
          ))}

          {done.length > 0 && (
            <section className="rem-group rem-done">
              <button type="button" className="rem-done-toggle" aria-expanded={showDone} onClick={() => setShowDone(v => !v)}>
                <ChevronIcon open={showDone} />
                已完成 <span className="muted">{done.length}</span>
              </button>
              {showDone && (
                <ul>
                  {done.map(r => (
                    <ReminderRow
                      key={r.id}
                      reminder={r}
                      now={now}
                      editing={editing === r.id}
                      disabled={!connected}
                      onToggle={() => toggle(r)}
                      onEdit={() => setEditing(r.id)}
                      onClose={() => setEditing(null)}
                      onSave={patch => run(() => api.updateReminder(r.id, patch))}
                      onDelete={() => run(() => api.deleteReminder(r.id))}
                    />
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ due fields

export interface DueDraft {
  date: string
  time: string
}

export const draftOf = (r?: Pick<Reminder, 'dueDate' | 'dueAt'>): DueDraft => {
  if (r?.dueAt !== undefined) {
    const at = new Date(r.dueAt)
    return { date: dayKey(at), time: clockOf(at) }
  }
  return { date: r?.dueDate ?? '', time: '' }
}

/** Date and time inputs → the API's fields. A time without a day means today. */
export function dueInput(draft: DueDraft): Pick<ReminderInput, 'dueDate' | 'dueAt'> {
  const date = draft.date || (draft.time ? dayKey(new Date()) : '')
  if (!date) return { dueDate: null, dueAt: null }
  if (!draft.time) return { dueDate: date }
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = draft.time.split(':').map(Number)
  return { dueAt: new Date(y!, m! - 1, d!, hh, mm).getTime() }
}

/** Opens the native date / time picker when the field (not just its tiny text) is clicked. */
const openPicker = (event: MouseEvent<HTMLLabelElement>) => {
  const input = event.currentTarget.querySelector('input')
  if (!input || input.disabled || event.target === input) return
  try {
    input.showPicker()
  } catch {
    input.focus()
  }
}

export function DueFields({ draft, onChange, disabled, clearable = true, timeTitle = '时间（到点时 Circle 会提醒你）' }: { draft: DueDraft; onChange: (draft: DueDraft) => void; disabled?: boolean; clearable?: boolean; timeTitle?: string }) {
  return (
    <div className="rem-due-fields">
      <label className="rem-field" title="日期" onClick={openPicker}>
        <CalendarIcon />
        <input type="date" value={draft.date} disabled={disabled} onChange={e => onChange({ ...draft, date: e.target.value })} aria-label="日期" />
      </label>
      <label className="rem-field" title={timeTitle} onClick={openPicker}>
        <ClockIcon />
        <input type="time" value={draft.time} disabled={disabled} onChange={e => onChange({ ...draft, time: e.target.value })} aria-label="时间" />
      </label>
      {clearable && (draft.date || draft.time) && (
        <button type="button" className="rem-clear" disabled={disabled} onClick={() => onChange({ date: '', time: '' })}>
          不设时间
        </button>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ new reminder

function NewReminder({ disabled, onAdd }: { disabled: boolean; onAdd: (input: ReminderInput) => Promise<boolean> }) {
  const [title, setTitle] = useState('')
  const [due, setDue] = useState<DueDraft>({ date: '', time: '' })
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLFormElement>(null)

  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    const text = title.trim()
    if (!text || busy) return
    setBusy(true)
    const ok = await onAdd({ title: text, ...withoutNulls(dueInput(due)) })
    setBusy(false)
    if (ok) {
      setTitle('')
      setDue({ date: '', time: '' })
    }
  }

  return (
    <form
      ref={box}
      className="rem-new"
      data-open={open || title !== '' || undefined}
      onSubmit={submit}
      onFocus={() => setOpen(true)}
      onBlur={event => {
        if (!box.current?.contains(event.relatedTarget as Node | null)) setOpen(false)
      }}
    >
      <div className="rem-new-line">
        <span className="rem-new-plus" aria-hidden="true">
          <PlusIcon />
        </span>
        <input
          className="rem-new-title"
          placeholder="添加目标"
          value={title}
          disabled={disabled || busy}
          maxLength={500}
          onChange={e => setTitle(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              setTitle('')
              setDue({ date: '', time: '' })
              ;(e.target as HTMLInputElement).blur()
            }
          }}
          aria-label="新目标"
        />
        {title.trim() !== '' && (
          <button type="submit" className="primary rem-new-add" disabled={busy}>
            添加
          </button>
        )}
      </div>
      {(open || title !== '') && <DueFields draft={due} onChange={setDue} disabled={disabled || busy} />}
    </form>
  )
}

export const withoutNulls = (input: ReminderInput): ReminderInput => Object.fromEntries(Object.entries(input).filter(([, v]) => v !== null)) as ReminderInput

// ------------------------------------------------------------------ one row

function ReminderRow({
  reminder: r,
  now,
  editing,
  disabled,
  onToggle,
  onEdit,
  onClose,
  onSave,
  onDelete,
}: {
  reminder: Reminder
  now: Date
  editing: boolean
  disabled: boolean
  onToggle: () => void
  onEdit: () => void
  onClose: () => void
  onSave: (patch: ReminderInput) => Promise<boolean>
  onDelete: () => Promise<boolean>
}) {
  const overdue = isOverdue(r, now)
  const due = dueLabel(r, now)
  return (
    <li className="rem-row" data-done={r.completed || undefined} data-editing={editing || undefined}>
      <button
        type="button"
        className="rem-check"
        role="checkbox"
        aria-checked={r.completed}
        aria-label={r.completed ? `标为未完成：${r.title}` : `完成：${r.title}`}
        disabled={disabled}
        onClick={onToggle}
      >
        {r.completed && <CheckIcon />}
      </button>
      {editing ? (
        <ReminderEditor reminder={r} disabled={disabled} onClose={onClose} onSave={onSave} onDelete={onDelete} />
      ) : (
        <>
          <button type="button" className="rem-body" onClick={onEdit} disabled={disabled} title={r.createdBy === 'agent' ? '由 Circle 添加 · 点击编辑' : '点击编辑'}>
            <span className="rem-title">{r.title}</span>
            {(due || r.notes || r.repeat) && (
              <span className="rem-meta">
                {due && (
                  <span className="rem-due" data-overdue={(overdue && !r.repeat) || undefined}>
                    {r.dueAt !== undefined ? <ClockIcon /> : <CalendarIcon />}
                    {due}
                  </span>
                )}
                {r.repeat && (
                  <span className="rem-repeat">
                    <RepeatIcon />
                    {REPEAT_LABELS[r.repeat]}
                  </span>
                )}
                {r.notes && <span className="rem-notes">{r.notes}</span>}
              </span>
            )}
          </button>
        </>
      )}
    </li>
  )
}

export function RepeatField({ value, timed, disabled, onChange }: { value: ReminderRepeat | ''; timed: boolean; disabled?: boolean; onChange: (value: ReminderRepeat | '') => void }) {
  return (
    <label className="rem-field rem-repeat-field" title={timed ? '按这个时间重复' : '先设一个具体时间'}>
      <RepeatIcon />
      <select value={timed ? value : ''} disabled={disabled || !timed} onChange={e => onChange(e.target.value as ReminderRepeat | '')} aria-label="重复">
        <option value="">不重复</option>
        {(Object.keys(REPEAT_LABELS) as ReminderRepeat[]).map(key => (
          <option key={key} value={key}>
            {REPEAT_LABELS[key]}
          </option>
        ))}
      </select>
    </label>
  )
}

function ReminderEditor({
  reminder: r,
  disabled,
  onClose,
  onSave,
  onDelete,
}: {
  reminder: Reminder
  disabled: boolean
  onClose: () => void
  onSave: (patch: ReminderInput) => Promise<boolean>
  onDelete: () => Promise<boolean>
}) {
  const [title, setTitle] = useState(r.title)
  const [notes, setNotes] = useState(r.notes ?? '')
  const [due, setDue] = useState<DueDraft>(() => draftOf(r))
  const [repeat, setRepeat] = useState<ReminderRepeat | ''>(r.repeat ?? '')
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const timed = due.time !== ''

  /** Only the fields that changed. */
  const patch = (): ReminderInput => {
    const next: ReminderInput = {}
    if (title.trim() && title.trim() !== r.title) next.title = title.trim()
    if (notes.trim() !== (r.notes ?? '')) next.notes = notes.trim() || null
    const before = draftOf(r)
    if (due.date !== before.date || due.time !== before.time) Object.assign(next, dueInput(due))
    const nextRepeat = timed ? repeat : ''
    if (nextRepeat !== (r.repeat ?? '')) next.repeat = nextRepeat || null
    return next
  }

  const save = async () => {
    const changes = patch()
    if (Object.keys(changes).length === 0) return onClose()
    setBusy(true)
    const ok = await onSave(changes)
    setBusy(false)
    if (ok) onClose()
  }

  const remove = async () => {
    setBusy(true)
    const ok = await onDelete()
    setBusy(false)
    if (ok) onClose()
  }

  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose()
    } else if (event.key === 'Enter' && !imeEnter(event.nativeEvent) && (event.metaKey || event.ctrlKey || (event.target as HTMLElement).tagName === 'INPUT')) {
      event.preventDefault()
      void save()
    }
  }

  return (
    <div className="rem-editor" ref={box} onKeyDown={keys}>
      <input className="rem-edit-title" value={title} autoFocus maxLength={500} disabled={busy} onChange={e => setTitle(e.target.value)} aria-label="标题" />
      <textarea className="rem-edit-notes" value={notes} placeholder="备注" rows={Math.min(6, Math.max(1, notes.split('\n').length))} maxLength={4000} disabled={busy} onChange={e => setNotes(e.target.value)} aria-label="备注" />
      <DueFields draft={due} onChange={setDue} disabled={busy || disabled} />
      <div className="rem-task-fields">
        <RepeatField value={repeat} timed={timed} disabled={busy || disabled} onChange={setRepeat} />
      </div>
      <div className="rem-edit-actions">
        <button type="button" className="icon rem-delete" aria-label="删除" title="删除" disabled={busy || disabled} onClick={remove}>
          <TrashIcon />
        </button>
        <span className="spacer" />
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button type="button" className="primary" disabled={busy || disabled || !title.trim()} onClick={() => void save()}>
          完成
        </button>
      </div>
    </div>
  )
}
