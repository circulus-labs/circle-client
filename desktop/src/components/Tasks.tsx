// The 定时任务 panel: work Circle does by itself at a set time, apart from the user's own to-dos
// (目标, Reminders.tsx). On the server these are reminders with a `task`: when one comes due the
// agent runs it in the background (a subagent) and reports in the conversation. A one-off task
// is marked done when it runs; a repeating one moves on to its next time. 立即开始 runs one now.
//
// Grouped into missed (it was due while the server was down), upcoming, and ran (folded away).
import { useMemo, useState, type FormEvent, type KeyboardEvent } from 'react'
import { api, cleanError, type Reminder, type ReminderInput, type ReminderRepeat } from '../bridge'
import { dayKey, dueLabel } from '../format'
import { ChevronIcon, ClockIcon, PlayIcon, PlusIcon, RepeatIcon, TrashIcon } from '../icons'
import { imeEnter } from '../ime'
import { useToast } from '../toasts'
import { draftOf, DueFields, dueInput, REPEAT_LABELS, RepeatField, useMinute, withoutNulls, type DueDraft } from './Reminders'

const TITLE_LENGTH = 40
const NO_TIME = '定时任务要设一个具体时间。'
const TIME_TITLE = '时间（到点 Circle 开始做）'

/** A title from the task's first line, when the user only wrote the task. */
function titleOf(task: string): string {
  const first = task.trim().split('\n')[0]!.trim()
  return first.length > TITLE_LENGTH ? `${first.slice(0, TITLE_LENGTH - 1)}…` : first
}

/** A time with no day is the next one: later today, or tomorrow if that time has passed. */
function nextDue(draft: DueDraft, now = new Date()): DueDraft {
  if (draft.date || !draft.time) return draft
  const [hh, mm] = draft.time.split(':').map(Number)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm)
  return today.getTime() > now.getTime() ? draft : { ...draft, date: dayKey(new Date(today.getTime() + 86_400_000)) }
}

const sortByDue = (a: Reminder, b: Reminder) => (a.dueAt ?? 0) - (b.dueAt ?? 0) || a.createdAt - b.createdAt

export function Tasks({ reminders, connected }: { reminders: Reminder[]; connected: boolean }) {
  const toast = useToast()
  const now = useMinute()
  const [editing, setEditing] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)

  const { missed, upcoming, done } = useMemo(() => {
    const tasks = reminders.filter(r => r.task)
    const open = tasks.filter(r => !r.completed)
    const isMissed = (r: Reminder) => !r.repeat && r.dueAt !== undefined && r.dueAt < now.getTime()
    return {
      missed: open.filter(isMissed).sort(sortByDue),
      upcoming: open.filter(r => !isMissed(r)).sort(sortByDue),
      done: tasks.filter(r => r.completed).sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0)),
    }
  }, [reminders, now])

  const run = async (work: () => Promise<unknown>) => {
    try {
      await work()
      return true
    } catch (error) {
      toast('error', connected ? cleanError(error) : '没连上服务器，改动没有保存。')
      return false
    }
  }
  const start = async (r: Reminder) => {
    if (await run(() => api.runReminder(r.id))) toast('info', `Circle 开始做「${r.title}」了，做完会在对话里告诉你。`)
  }

  const row = (r: Reminder, tone?: 'missed' | 'done') => (
    <TaskRow
      key={r.id}
      task={r}
      now={now}
      tone={tone}
      editing={editing === r.id}
      disabled={!connected}
      onEdit={() => setEditing(r.id)}
      onClose={() => setEditing(null)}
      onSave={patch => run(() => api.updateReminder(r.id, patch))}
      onDelete={() => run(() => api.deleteReminder(r.id))}
      onRun={() => void start(r)}
    />
  )

  return (
    <div className="panel reminders tasks">
      <div className="panel-scroll">
        <div className="panel-body">
          <header className="panel-head">
            <h1>定时任务</h1>
            {upcoming.length + missed.length > 0 && <span className="panel-count">{upcoming.length + missed.length} 项待执行</span>}
          </header>
          <p className="tasks-intro muted">Circle 自己要做的事：到点在后台执行，做完在对话里告诉你。你自己的待办在「目标」里。</p>

          {!connected && <p className="rem-offline">没连上服务器：现在只能查看，连上后才能修改。</p>}

          <NewTask disabled={!connected} onAdd={input => run(() => api.createReminder(input))} />

          {missed.length + upcoming.length + done.length === 0 && (
            <div className="rem-empty">
              <p>还没有定时任务。</p>
              <p className="muted">在上面添加，或者直接跟 Circle 说：“每个工作日早上 8 点帮我汇总 AI 新闻”。</p>
            </div>
          )}

          {missed.length > 0 && (
            <section className="rem-group" data-tone="danger">
              <h2>错过了</h2>
              <ul>{missed.map(r => row(r, 'missed'))}</ul>
            </section>
          )}
          {upcoming.length > 0 && (
            <section className="rem-group">
              <h2>接下来</h2>
              <ul>{upcoming.map(r => row(r))}</ul>
            </section>
          )}
          {done.length > 0 && (
            <section className="rem-group rem-done">
              <button type="button" className="rem-done-toggle" aria-expanded={showDone} onClick={() => setShowDone(v => !v)}>
                <ChevronIcon open={showDone} />
                已执行 <span className="muted">{done.length}</span>
              </button>
              {showDone && <ul>{done.map(r => row(r, 'done'))}</ul>}
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ new task

function NewTask({ disabled, onAdd }: { disabled: boolean; onAdd: (input: ReminderInput) => Promise<boolean> }) {
  const toast = useToast()
  const [task, setTask] = useState('')
  const [due, setDue] = useState<DueDraft>({ date: '', time: '' })
  const [repeat, setRepeat] = useState<ReminderRepeat | ''>('')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const reset = () => {
    setTask('')
    setDue({ date: '', time: '' })
    setRepeat('')
  }
  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    const text = task.trim()
    if (!text || busy) return
    if (!due.time) return toast('error', NO_TIME)
    setBusy(true)
    const ok = await onAdd({ title: titleOf(text), task: text, ...withoutNulls(dueInput(nextDue(due))), ...(repeat ? { repeat } : {}) })
    setBusy(false)
    if (ok) reset()
  }

  return (
    <form
      className="rem-new"
      data-open={open || task !== '' || undefined}
      onSubmit={submit}
      onFocus={() => setOpen(true)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
      }}
    >
      <div className="rem-new-line">
        <span className="rem-new-plus" aria-hidden="true">
          <PlusIcon />
        </span>
        <input
          className="rem-new-title"
          placeholder="新建定时任务：到点让 Circle 做什么"
          value={task}
          disabled={disabled || busy}
          maxLength={4000}
          onChange={e => setTask(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              reset()
              ;(e.target as HTMLInputElement).blur()
            }
          }}
          aria-label="新定时任务"
        />
        {task.trim() !== '' && (
          <button type="submit" className="primary rem-new-add" disabled={busy}>
            添加
          </button>
        )}
      </div>
      {(open || task !== '') && (
        <div className="tasks-new-when">
          <DueFields draft={due} onChange={setDue} disabled={disabled || busy} clearable={false} timeTitle={TIME_TITLE} />
          <RepeatField value={repeat} timed={due.time !== ''} disabled={disabled || busy} onChange={setRepeat} />
        </div>
      )}
    </form>
  )
}

// ------------------------------------------------------------------ one row

function TaskRow({
  task: r,
  now,
  tone,
  editing,
  disabled,
  onEdit,
  onClose,
  onSave,
  onDelete,
  onRun,
}: {
  task: Reminder
  now: Date
  tone?: 'missed' | 'done'
  editing: boolean
  disabled: boolean
  onEdit: () => void
  onClose: () => void
  onSave: (patch: ReminderInput) => Promise<boolean>
  onDelete: () => Promise<boolean>
  onRun: () => void
}) {
  const when =
    tone === 'done'
      ? `执行于 ${dueLabel({ dueAt: r.completedAt ?? r.dueAt }, now)}`
      : dueLabel(r, now)
  return (
    <li className="rem-row task-row" data-done={tone === 'done' || undefined} data-editing={editing || undefined}>
      <span className="task-icon" aria-hidden="true">
        {r.repeat ? <RepeatIcon /> : <ClockIcon />}
      </span>
      {editing ? (
        <TaskEditor task={r} disabled={disabled} onClose={onClose} onSave={onSave} onDelete={onDelete} />
      ) : (
        <>
          <button type="button" className="rem-body" onClick={onEdit} disabled={disabled} title={r.createdBy === 'agent' ? '由 Circle 添加 · 点击编辑' : '点击编辑'}>
            <span className="rem-title">{r.title}</span>
            <span className="rem-meta">
              {when && (
                <span className="rem-due" data-overdue={tone === 'missed' || undefined}>
                  {when}
                </span>
              )}
              {r.repeat && (
                <span className="rem-repeat">
                  <RepeatIcon />
                  {REPEAT_LABELS[r.repeat]}
                </span>
              )}
            </span>
            {r.task && r.task !== r.title && <span className="task-text">{r.task}</span>}
          </button>
          <button type="button" className="rem-run" disabled={disabled} title="现在就让 Circle 做" onClick={onRun}>
            <PlayIcon />
            {tone === 'done' ? '再做一次' : '立即开始'}
          </button>
        </>
      )}
    </li>
  )
}

function TaskEditor({
  task: r,
  disabled,
  onClose,
  onSave,
  onDelete,
}: {
  task: Reminder
  disabled: boolean
  onClose: () => void
  onSave: (patch: ReminderInput) => Promise<boolean>
  onDelete: () => Promise<boolean>
}) {
  const toast = useToast()
  const [title, setTitle] = useState(r.title)
  const [task, setTask] = useState(r.task ?? '')
  const [due, setDue] = useState<DueDraft>(() => draftOf(r))
  const [repeat, setRepeat] = useState<ReminderRepeat | ''>(r.repeat ?? '')
  const [busy, setBusy] = useState(false)
  const timed = due.time !== ''

  /** Only the fields that changed. */
  const patch = (): ReminderInput => {
    const next: ReminderInput = {}
    if (title.trim() && title.trim() !== r.title) next.title = title.trim()
    if (task.trim() && task.trim() !== r.task) next.task = task.trim()
    const before = draftOf(r)
    if (due.date !== before.date || due.time !== before.time) Object.assign(next, dueInput(nextDue(due)))
    const nextRepeat = timed ? repeat : ''
    if (nextRepeat !== (r.repeat ?? '')) next.repeat = nextRepeat || null
    // A task that ran is done; a new time puts it back in line.
    if (r.completed && next.dueAt !== undefined) next.completed = false
    return next
  }

  const save = async () => {
    if (!task.trim()) return toast('error', '写一下到点让 Circle 做什么。')
    if (!timed) return toast('error', NO_TIME)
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
    <div className="rem-editor" onKeyDown={keys}>
      <input className="rem-edit-title" value={title} autoFocus maxLength={500} disabled={busy} onChange={e => setTitle(e.target.value)} aria-label="标题" />
      <textarea
        className="rem-edit-task"
        value={task}
        placeholder="到点让 Circle 做什么，比如“汇总今天的 AI 新闻，挑三条最重要的”"
        rows={Math.min(6, Math.max(2, task.split('\n').length))}
        maxLength={4000}
        disabled={busy}
        onChange={e => setTask(e.target.value)}
        aria-label="任务内容"
      />
      <div className="tasks-new-when">
        <DueFields draft={due} onChange={setDue} disabled={busy || disabled} clearable={false} timeTitle={TIME_TITLE} />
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
