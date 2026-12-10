// Context pane (Settings → 上下文): what the model reads on every request, by module, and what it
// costs. The breakdown comes from the agent's report of its last request (GET /v1/context); the
// persona, instructions, sections, tools and tool-output rule are ModelSettings.context (the agent
// restarts once idle to apply them); the memory is USER.md, saved straight into the workspace.
import { useCallback, useEffect, useState } from 'react'
import { api, cleanError, type ContextReport, type ContextSettings, type SettingsResponse } from '../bridge'
import { useToast } from '../toasts'
import { Switch } from './Plugins'

const SECTION_LABELS: Record<string, string> = {
  'deployment:persona-prefix': '人设',
  'circle-context:instructions': '你的指令',
  'circle-feeds:user-profile': '记忆（USER.md）',
  'circle-gmail:guide': 'Gmail 说明和写信风格',
  'circle-context:tool-results': '工具输出的用法',
  'circle:workspace-lock': '工作区范围',
}
/** Sections that are edited above instead of switched off here. */
const EDITED_SECTIONS = new Set(['deployment:persona-prefix', 'circle-context:instructions'])
const BUDGETS = [20_000, 50_000, 100_000, 0]
const DEFAULT_BUDGET = 50_000
const RESTART = '，agent 会在空闲时重启生效'

const k = (n: number) => (n >= 10_000 ? `${(n / 1000).toFixed(0)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n))

export function Context({ active }: { active: boolean }) {
  const toast = useToast()
  const [settings, setSettings] = useState<SettingsResponse | null>(null)
  const [report, setReport] = useState<ContextReport | Error | null>(null)
  const [memory, setMemory] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [s, r] = await Promise.all([api.settings(), api.contextReport()])
      setSettings(s)
      setReport(r)
    } catch (error) {
      setReport(error instanceof Error ? error : new Error(String(error)))
    }
    try {
      setMemory((await api.memory()).text)
    } catch {
      setMemory(null)
    }
  }, [])
  useEffect(() => {
    if (active) void load()
  }, [active, load])
  useEffect(() => api.onSettings(() => void load()), [load])

  if (report === null) return <section className="pane"><p className="muted">读取中…</p></section>
  if (report instanceof Error) {
    return (
      <section className="pane">
        <p className="muted">{/not found|404|501|unsupported/i.test(report.message) ? '这个版本的 agent 还不能管理上下文，先更新 Circle。' : cleanError(report.message)}</p>
        <button type="button" className="text-button" onClick={() => void load()}>重试</button>
      </section>
    )
  }

  const context: ContextSettings = settings?.context ?? {}
  const save = async (next: ContextSettings, done: string): Promise<boolean> => {
    if (!settings) return false
    try {
      const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined && !(typeof v === 'string' && v.trim() === '')))
      setSettings(await api.updateSettings({ revision: settings.revision, context: Object.keys(clean).length ? clean : null }))
      toast('info', done)
      return true
    } catch (error) {
      toast('error', cleanError(error instanceof Error ? error.message : String(error)))
      await load()
      return false
    }
  }

  const sectionTokens = report.sections.filter(s => s.enabled).reduce((a, s) => a + s.tokens, 0)
  const toolTokens = report.tools.reduce((a, t) => a + t.tokens, 0)
  const prompt = report.lastRequest?.promptTokens ?? 0
  const conversation = Math.max(0, prompt - sectionTokens - toolTokens)
  const hidden = new Set(context.tools?.disabled ?? [])
  const tools = [...report.tools, ...[...hidden].filter(n => !report.tools.some(t => t.name === n)).map(name => ({ name, tokens: 0 }))]
  const results = context.toolResults ?? {}
  const trimOn = results.enabled !== false
  const budget = results.turnBudgetTokens ?? DEFAULT_BUDGET

  return (
    <section className="pane context-pane">
      <h4>上一次请求</h4>
      {report.measured && report.lastRequest ? (
        <>
          <div className="context-bar" role="img" aria-label={`提示词 ${k(sectionTokens)}，工具 ${k(toolTokens)}，对话 ${k(conversation)}`}>
            <span className="seg prompt" style={{ flexGrow: sectionTokens }} />
            <span className="seg tools" style={{ flexGrow: toolTokens }} />
            <span className="seg convo" style={{ flexGrow: conversation }} />
          </div>
          <div className="context-legend">
            <span><i className="dot prompt" />提示词 {k(sectionTokens)}</span>
            <span><i className="dot tools" />工具定义 {k(toolTokens)}</span>
            <span><i className="dot convo" />对话 {k(conversation)}</span>
            <span className="muted">共 {k(prompt)} token，命中缓存 {k(report.lastRequest.cachedTokens)}</span>
          </div>
          {report.toolOutputChars !== undefined && <p className="field-hint">上下文里还留着 {k(report.toolOutputChars)} 字符的工具输出（这一轮的，轮结束后换成一行占位）。</p>}
        </>
      ) : (
        <p className="field-hint">agent 回答过一次之后，这里会显示每一部分占了多少 token。</p>
      )}

      <h4>人设</h4>
      <TextCard
        value={context.persona ?? ''}
        placeholder="默认：Circle，一个了解你、说话自然简短的个人助理。写在这里的内容会整段替换默认人设，例如：你叫小圆，说话像朋友，回答尽量一句话。"
        onSave={text => save({ ...context, persona: text || undefined }, text ? `人设已更新${RESTART}` : `人设恢复默认${RESTART}`)}
      />

      <h4>你的指令</h4>
      <TextCard
        value={context.instructions ?? ''}
        placeholder="每次都会带上的要求，例如：回答用中文；先给结论；代码用 Python 和 uv。"
        onSave={text => save({ ...context, instructions: text || undefined }, text ? `指令已更新${RESTART}` : `指令已清空${RESTART}`)}
      />

      <h4>记忆</h4>
      {memory === null ? (
        <p className="field-hint">agent 不在线时不能编辑记忆。</p>
      ) : (
        <TextCard
          value={memory}
          rows={10}
          mono
          placeholder="还没有 USER.md。Circle 会从对话里整理；你也可以直接写。"
          onSave={async text => {
            try {
              setMemory((await api.saveMemory(text)).text)
              toast('info', '记忆已保存，下一条消息就会用上')
              return true
            } catch (error) {
              toast('error', cleanError(error instanceof Error ? error.message : String(error)))
              return false
            }
          }}
        />
      )}
      <p className="field-hint">记忆就是工作区里的 USER.md：关于你、偏好、关注的话题、订阅。它每次都会放进提示词，越长越费 token。</p>

      <h4>提示词模块</h4>
      <div className="group">
        {report.sections.filter(s => !EDITED_SECTIONS.has(s.name)).map(s => {
          const on = context.sections?.[s.name] !== false
          return (
            <div className="row-item" key={s.name}>
              <span className="label">
                {SECTION_LABELS[s.name] ?? s.name}
                <span className="sub">{SECTION_LABELS[s.name] ? `${s.name} · ` : ''}约 {k(s.tokens)} token</span>
              </span>
              <Switch
                label={SECTION_LABELS[s.name] ?? s.name}
                on={on}
                onChange={async next => {
                  const sections = { ...(context.sections ?? {}) }
                  if (next) delete sections[s.name]
                  else sections[s.name] = false
                  await save({ ...context, sections: Object.keys(sections).length ? sections : undefined }, `${next ? '打开' : '关闭'}了「${SECTION_LABELS[s.name] ?? s.name}」${RESTART}`)
                }}
              />
            </div>
          )
        })}
        {report.sections.length === 0 && <p className="field-hint">agent 回答过一次之后才知道有哪些模块。</p>}
      </div>

      <h4>工具</h4>
      <div className="group context-tools">
        {tools.map(t => (
          <div className="row-item" key={t.name}>
            <span className="label">
              <code>{t.name}</code>
              <span className="sub">{hidden.has(t.name) ? '已隐藏' : `定义约 ${k(t.tokens)} token`}</span>
            </span>
            <Switch
              label={t.name}
              on={!hidden.has(t.name)}
              onChange={async next => {
                const set = new Set(hidden)
                if (next) set.delete(t.name)
                else set.add(t.name)
                await save({ ...context, tools: set.size ? { disabled: [...set] } : undefined }, `${next ? '恢复' : '隐藏'}了 ${t.name}${RESTART}`)
              }}
            />
          </div>
        ))}
      </div>
      <p className="field-hint">每个工具的说明每次请求都要发一遍。用不到的关掉，agent 就看不到也用不了它。</p>

      <h4>工具输出</h4>
      <div className="group">
        <div className="row-item">
          <span className="label">用完就移出上下文</span>
          <Switch
            label="用完就移出上下文"
            on={trimOn}
            onChange={async on => void (await save({ ...context, toolResults: on ? (budget !== DEFAULT_BUDGET ? { turnBudgetTokens: budget } : undefined) : { enabled: false, ...(budget !== DEFAULT_BUDGET ? { turnBudgetTokens: budget } : {}) } }, on ? `工具输出用完就移出上下文${RESTART}` : `工具输出会一直留在上下文里${RESTART}`))}
          />
        </div>
        <label className="row-item">
          <span className="label">一轮内最多保留</span>
          <select
            className="policy"
            value={budget}
            disabled={!trimOn}
            onChange={e => {
              const n = Number(e.target.value)
              void save({ ...context, toolResults: n === DEFAULT_BUDGET ? undefined : { turnBudgetTokens: n } }, n === 0 ? `一轮之内不清理，轮结束后再移出${RESTART}` : `一轮内工具输出超过 ${k(n)} token 时清理较早的${RESTART}`)
            }}
          >
            {BUDGETS.map(n => (
              <option key={n} value={n}>
                {n === 0 ? '不限（轮结束后才清）' : `${k(n)} token${n === DEFAULT_BUDGET ? '（默认）' : ''}`}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="field-hint">网页、快照、命令结果只在产生它的那一轮里完整保留；这一轮结束后换成一行占位（工具、网址、大小），需要时再调用一次。一轮里工具输出堆得太多时，较早的也会先清掉；agent 重新去取被清掉的内容时，这一轮就不再清。你的回答、子任务的报告和图片不受影响。</p>

      <h4>子任务</h4>
      <div className="group">
        <div className="row-item">
          <span className="label">
            精简子任务的上下文
            <span className="sub">不带记忆和 Gmail 说明，也不能发邮件、加待办、用登录</span>
          </span>
          <Switch
            label="精简子任务的上下文"
            on={context.subagents?.slim !== false}
            onChange={async on => void (await save({ ...context, subagents: on ? undefined : { slim: false } }, on ? `子任务只带必要的上下文${RESTART}` : `子任务带完整的上下文${RESTART}`))}
          />
        </div>
      </div>
    </section>
  )
}

function TextCard({ value, placeholder, rows = 4, mono = false, onSave }: { value: string; placeholder: string; rows?: number; mono?: boolean; onSave: (text: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)
  useEffect(() => setDraft(value), [value])
  const dirty = draft !== value
  return (
    <div className="text-card">
      <textarea className={mono ? 'mono' : undefined} rows={rows} value={draft} placeholder={placeholder} onChange={e => setDraft(e.target.value)} />
      <div className="text-card-actions">
        <span className="muted">{draft.length > 0 ? `约 ${k(Math.ceil(draft.length / 2))} token` : ''}</span>
        {dirty && (
          <button type="button" className="text-button" disabled={saving} onClick={() => setDraft(value)}>
            还原
          </button>
        )}
        <button
          type="button"
          className="primary small"
          disabled={!dirty || saving}
          onClick={async () => {
            setSaving(true)
            await onSave(draft.trim() ? draft : '')
            setSaving(false)
          }}
        >
          保存
        </button>
      </div>
    </div>
  )
}
