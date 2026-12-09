// Models pane: which model the agent runs (provider, model, reasoning effort), the provider keys
// (write-only: typed here, handed to the agent through the server, never shown again), and the
// user's own endpoints (Ollama, a proxy...). The server keeps the settings; every device sees
// the same ones and a change from elsewhere refreshes this pane.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { CUSTOM_PROVIDER_APIS, customKeyName, parseCustomProvider } from '@circle/client-core'
import { api, ask, tell, cleanError, type CustomProvider, type ModelInfo, type ModelsResponse, type ProviderInfo, type ReasoningEffort, type SettingsResponse } from '../bridge'
import { useToast } from '../toasts'
import { Switch } from './Plugins'

const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  off: '关闭',
  minimal: '最少',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
}
const OTHER = '__other__'

/** "provider/model" → its halves, using the same provider ids GET /v1/models lists. */
function split(ref: string): { provider: string; model: string } {
  const slash = ref.indexOf('/')
  return slash < 0 ? { provider: '', model: ref } : { provider: ref.slice(0, slash), model: ref.slice(slash + 1) }
}

const money = (n: number) => (n >= 1 ? `$${n.toFixed(n % 1 === 0 ? 0 : 2)}` : `$${n.toFixed(2).replace(/0$/, '')}`)
const tokens = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}K`)
function modelLabel(m: ModelInfo): string {
  const parts = [m.name || m.id]
  if (m.cost) parts.push(`${money(m.cost.input)} / ${money(m.cost.output)}`)
  if (m.contextWindow) parts.push(tokens(m.contextWindow))
  return parts.join(' · ')
}

export function Models({ active }: { active: boolean }) {
  const toast = useToast()
  const [settings, setSettings] = useState<SettingsResponse | Error | null>(null)
  const [catalog, setCatalog] = useState<ModelsResponse | null>(null)

  const load = useCallback(async () => {
    try {
      const [s, m] = await Promise.all([api.settings(), api.models()])
      setSettings(s)
      setCatalog(m)
    } catch (error) {
      setSettings(error instanceof Error ? error : new Error(String(error)))
    }
  }, [])
  useEffect(() => {
    if (active) void load()
  }, [active, load])
  // Another device (or the server) changed them.
  useEffect(() => api.onSettings(() => void load()), [load])

  if (settings === null) return <section className="pane"><p className="muted">读取中…</p></section>
  if (settings instanceof Error) {
    const old = /not found|404/i.test(settings.message)
    return (
      <section className="pane">
        <div className="empty">{old ? '这个服务器还不支持模型设置，请先更新 circle-gateway。' : `读不到模型设置：${cleanError(settings)}`}</div>
      </section>
    )
  }

  const save = async (patch: Omit<Parameters<typeof api.updateSettings>[0], 'revision'>, done: string) => {
    try {
      setSettings(await api.updateSettings({ revision: settings.revision, ...patch }))
      setCatalog(await api.models())
      toast('info', done)
      return true
    } catch (error) {
      const message = cleanError(error)
      if (/changed on another device|409/.test(message)) {
        toast('warning', '设置刚在别的设备上改过，已刷新，请再改一次。')
        await load()
      } else toast('error', message)
      return false
    }
  }

  return (
    <section className="pane models-pane">
      {!settings.agent.connected && <div className="conn-notice">agent 现在不在线。模型可以先选好，它连上后生效；API key 要等它在线才能设置。</div>}
      {settings.agent.connected && !settings.agent.supported && <div className="conn-notice">agent 的镜像版本较旧，还不能在这里设置 API key 和自定义端点。请更新 circle-agent。</div>}
      {settings.lastError && <div className="conn-notice warn">上次切换没有成功，已回到之前的模型：{settings.lastError}</div>}
      <ModelPicker settings={settings} catalog={catalog} onSave={save} />
      <Compaction settings={settings} catalog={catalog} onSave={save} />
      <Keys settings={settings} catalog={catalog} onChanged={load} />
      <Endpoints settings={settings} onSave={save} />
    </section>
  )
}

// ---------------------------------------------------------------------------- current model

function ModelPicker({ settings, catalog, onSave }: { settings: SettingsResponse; catalog: ModelsResponse | null; onSave: (patch: { model?: string; reasoning?: ReasoningEffort | null }, done: string) => Promise<boolean> }) {
  const providers = catalog?.providers ?? []
  const current = split(settings.model)
  const [provider, setProvider] = useState(current.provider)
  const [model, setModel] = useState(current.model)
  const [typed, setTyped] = useState('')
  /** The user picked "其他" to type a model id the catalog does not list. */
  const [other, setOther] = useState(false)
  const [reasoning, setReasoning] = useState<ReasoningEffort | ''>(settings.reasoning ?? '')
  const [saving, setSaving] = useState(false)

  // Follow the server when it changes underneath (save, another device).
  useEffect(() => {
    const c = split(settings.model)
    setProvider(c.provider)
    setModel(c.model)
    setTyped('')
    setOther(false)
    setReasoning(settings.reasoning ?? '')
  }, [settings.model, settings.reasoning, settings.revision])

  const info = providers.find(p => p.id === provider)
  const listed = info?.models.some(m => m.id === model) ?? false
  const choice = info && (other || !listed) ? OTHER : model
  const chosenModel = choice === OTHER ? undefined : info?.models.find(m => m.id === model)
  const efforts = chosenModel?.efforts ?? []
  // Typing replaces the model; an unlisted current model stays until something is typed.
  const modelId = choice === OTHER ? typed.trim() || (listed ? '' : model) : model
  const ref = provider ? `${provider}/${modelId}` : modelId
  const effort = reasoning && (efforts.length === 0 || efforts.includes(reasoning)) ? reasoning : ''
  const dirty = ref !== settings.model || effort !== (settings.reasoning ?? '')
  const keyMissing = info?.keyName && settings.credentials && !settings.credentials[info.keyName]?.configured

  const pickProvider = (id: string) => {
    setProvider(id)
    const first = providers.find(p => p.id === id)?.models[0]?.id ?? ''
    setModel(id === current.provider ? current.model : first)
    setTyped('')
    setOther(false)
  }

  const submit = async () => {
    setSaving(true)
    await onSave({ model: ref, reasoning: effort === '' ? null : effort }, `已切换到 ${ref}，agent 会在空闲时重启生效`)
    setSaving(false)
  }

  return (
    <>
      <h4>当前模型</h4>
      <div className="group">
        <label className="row-item">
          <span className="label">供应商</span>
          {providers.length > 0 ? (
            <select className="policy wide" value={provider} onChange={e => pickProvider(e.target.value)}>
              {!info && provider && <option value={provider}>{provider}</option>}
              {providers.map(p => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.custom ? '（自定义）' : ''}
                  {p.keyName && settings.credentials && !settings.credentials[p.keyName]?.configured ? ' · 未设 key' : ''}
                </option>
              ))}
            </select>
          ) : (
            <span className="value muted">{provider || '—'}</span>
          )}
        </label>
        <label className="row-item">
          <span className="label">模型</span>
          {info ? (
            <select
              className="policy wide"
              value={choice}
              onChange={e => {
                if (e.target.value === OTHER) {
                  setOther(true)
                  setTyped('')
                } else {
                  setOther(false)
                  setModel(e.target.value)
                }
              }}
            >
              {info.models.map(m => (
                <option key={m.id} value={m.id}>
                  {modelLabel(m)}
                </option>
              ))}
              <option value={OTHER}>其他（手动输入）</option>
            </select>
          ) : (
            <input className="inline-input" value={typed || settings.model} onChange={e => setTyped(e.target.value)} placeholder="provider/model" aria-label="模型" />
          )}
        </label>
        {info && choice === OTHER && (
          <div className="row-item">
            <span className="label">模型 id</span>
            <input className="inline-input" value={typed} placeholder={listed ? '模型 id' : model} onChange={e => setTyped(e.target.value)} aria-label="模型 id" />
          </div>
        )}
        <label className="row-item">
          <span className="label">推理强度</span>
          {chosenModel && efforts.length === 0 ? (
            <span className="value muted">这个模型不支持</span>
          ) : (
            <select className="policy wide" value={effort} onChange={e => setReasoning(e.target.value as ReasoningEffort | '')}>
              <option value="">模型默认</option>
              {(efforts.length > 0 ? efforts : (Object.keys(EFFORT_LABELS) as ReasoningEffort[])).map(level => (
                <option key={level} value={level}>
                  {EFFORT_LABELS[level]}（{level}）
                </option>
              ))}
            </select>
          )}
        </label>
      </div>
      <div className="model-actions">
        <span className="field-hint">
          {keyMissing ? <span className="warn">{info!.name} 还没设置 API key，切过去之后对话会报错。</span> : chosenModel?.cost ? `每百万 token：输入 ${money(chosenModel.cost.input)}，输出 ${money(chosenModel.cost.output)}。推理也按输出计费。` : ''}
        </span>
        <button type="button" className="primary small" disabled={!dirty || saving || modelId === ''} onClick={submit}>
          {saving ? '保存中…' : '保存'}
        </button>
      </div>
    </>
  )
}

// ---------------------------------------------------------------------------- compaction

type CompactAt = NonNullable<SettingsResponse['compactAt']>
const COMPACT_POINTS: CompactAt[] = [300_000, 400_000, 500_000, 1_000_000]

/**
 * When a long conversation is summarised to make room. Earlier means cheaper, faster turns (and
 * scheduled tasks in subagents stay small); later keeps more of the conversation word for word.
 */
type CompactPatch = { compactAt?: CompactAt | null; idleCompactHours?: IdleHours | null; compactModel?: string | null; compactDivider?: boolean | null }
type IdleHours = NonNullable<SettingsResponse['idleCompactHours']>
const IDLE_HOURS: IdleHours[] = [1, 2, 4, 8, 12, 24]
const SAME_MODEL = ''

function Compaction({ settings, catalog, onSave }: { settings: SettingsResponse; catalog: ModelsResponse | null; onSave: (patch: CompactPatch, done: string) => Promise<boolean> }) {
  const [saving, setSaving] = useState(false)
  const value = settings.compactAt ?? ''
  const { provider, model } = split(settings.model)
  const window = catalog?.providers.find(p => p.id === provider)?.models.find(m => m.id === model)?.contextWindow
  const idle = settings.idleCompactHours ?? 4
  const summaryModel = settings.compactModel ?? SAME_MODEL
  const divider = settings.compactDivider !== false
  const listed = (catalog?.providers ?? []).some(p => p.models.some(m => `${p.id}/${m.id}` === summaryModel))

  const apply = async (patch: CompactPatch, done: string) => {
    setSaving(true)
    await onSave(patch, done)
    setSaving(false)
  }
  const pick = (next: string) => {
    const at = next === '' ? null : (Number(next) as CompactAt)
    return apply({ compactAt: at }, at === null ? '上下文压缩已恢复默认，agent 会在空闲时重启生效' : `上下文到 ${tokens(at)} 时压缩，agent 会在空闲时重启生效`)
  }
  const pickIdle = (next: string) => {
    const hours = Number(next) as IdleHours
    return apply({ idleCompactHours: hours === 4 ? null : hours }, hours === 0 ? '离开后不再自动压缩' : `离开 ${hours} 小时后自动压缩`)
  }
  const pickModel = (next: string) =>
    apply({ compactModel: next === SAME_MODEL ? null : next }, next === SAME_MODEL ? '摘要改回由对话模型来写' : `摘要改由 ${next} 来写，agent 会在空闲时重启生效`)

  return (
    <>
      <h4>上下文压缩</h4>
      <div className="group">
        <label className="row-item">
          <span className="label">压缩时机</span>
          <select className="policy wide" value={value} disabled={saving} onChange={e => void pick(e.target.value)}>
            <option value="">默认（模型窗口的 80%{window ? `，约 ${tokens(Math.floor(window * 0.8))}` : ''}）</option>
            {COMPACT_POINTS.map(at => (
              <option key={at} value={at}>
                到 {tokens(at)} token 时压缩
              </option>
            ))}
          </select>
        </label>
        <label className="row-item">
          <span className="label">离开后压缩</span>
          <select className="policy wide" value={idle} disabled={saving} onChange={e => void pickIdle(e.target.value)}>
            {IDLE_HOURS.map(h => (
              <option key={h} value={h}>
                离开 {h} 小时后{h === 4 ? '（默认）' : ''}
              </option>
            ))}
            <option value={0}>不自动压缩</option>
          </select>
        </label>
        <label className="row-item">
          <span className="label">写摘要的模型</span>
          <select className="policy wide" value={summaryModel} disabled={saving} onChange={e => void pickModel(e.target.value)}>
            <option value={SAME_MODEL}>和对话相同（默认）</option>
            {!listed && summaryModel !== SAME_MODEL && <option value={summaryModel}>{summaryModel}</option>}
            {(catalog?.providers ?? []).map(p => (
              <optgroup key={p.id} label={p.name}>
                {p.models.map(m => (
                  <option key={m.id} value={`${p.id}/${m.id}`}>
                    {modelLabel(m)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <div className="row-item">
          <span className="label">在对话里画一道撕痕</span>
          <Switch label="压缩处的撕痕" on={divider} onChange={async on => void (await onSave({ compactDivider: on ? null : false }, on ? '压缩的地方会画一道撕痕' : '不再画撕痕'))} />
        </div>
      </div>
      <p className="field-hint">
        对话越过这个长度时，较早的部分会被总结成一段摘要，最近的对话原样保留。压得早，每轮更快更省、子任务也不容易撑满；压得晚，记得的原话更多。
        你离开一阵之后（从你最后一条消息算），Circle 也会趁空闲先压缩一次，回来时第一条消息就从短的上下文开始。写摘要默认用对话模型（能复用它的缓存）；换成便宜的模型更省，但摘要可能粗一些。
        {settings.compactAt && window && settings.compactAt >= window * 0.9 ? ` 当前模型的窗口是 ${tokens(window)}，会在装满之前就压缩。` : ''}
      </p>
    </>
  )
}

// ---------------------------------------------------------------------------- keys

function Keys({ settings, catalog, onChanged }: { settings: SettingsResponse; catalog: ModelsResponse | null; onChanged: () => Promise<void> }) {
  const toast = useToast()
  const [showAll, setShowAll] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const current = split(settings.model).provider
  const credentials = settings.credentials ?? {}
  const canEdit = settings.agent.connected && settings.agent.supported

  const rows = useMemo(() => {
    const all = (catalog?.providers ?? []).filter((p): p is ProviderInfo & { keyName: string } => !!p.keyName)
    const shown = showAll ? all : all.filter(p => credentials[p.keyName]?.configured || p.id === current || p.custom)
    return { all, shown }
  }, [catalog, credentials, current, showAll])

  const store = async (name: string) => {
    setBusy(true)
    try {
      await api.setCredential(name, value)
      setEditing(null)
      setValue('')
      toast('info', '已保存。key 只存在 agent 那里，中继和这台设备都不保留。')
      await onChanged()
    } catch (error) {
      toast('error', cleanError(error))
    }
    setBusy(false)
  }

  const remove = async (p: ProviderInfo & { keyName: string }) => {
    if (!(await ask(`删除 ${p.name} 的 API key？之后用它的模型会报错，直到重新设置。`))) return
    try {
      const status = await api.deleteCredential(p.keyName)
      toast('info', status.configured ? `已删除。agent 的部署环境里还有一个 ${p.keyName}，现在用的是那个。` : '已删除')
      await onChanged()
    } catch (error) {
      toast('error', cleanError(error))
    }
  }

  return (
    <>
      <h4>API key</h4>
      {rows.all.length === 0 ? (
        <p className="conn-empty">{settings.agent.connected ? '读不到 agent 的供应商列表。' : 'agent 在线时才能看到和设置。'}</p>
      ) : (
        <ul className="perm-list">
          {rows.shown.map(p => {
            const status = credentials[p.keyName]
            return (
              <li key={p.keyName} className="perm-row key-row">
                <div className="perm-text">
                  <div className="perm-title">{p.name}</div>
                  <div className="perm-desc">
                    <code>{p.keyName}</code>
                    {status?.configured ? ` · 已设置${status.hint ? ` ${status.hint}` : ''}${status.source === 'env' ? '（来自部署环境）' : ''}` : ' · 未设置'}
                  </div>
                  {editing === p.keyName && (
                    <form
                      className="key-edit"
                      onSubmit={e => {
                        e.preventDefault()
                        if (value.trim()) void store(p.keyName)
                      }}
                    >
                      <input type="password" autoComplete="off" spellCheck={false} autoFocus value={value} onChange={e => setValue(e.target.value)} placeholder="粘贴 API key" aria-label={`${p.name} API key`} />
                      <button type="submit" className="primary small" disabled={busy || !value.trim()}>
                        保存
                      </button>
                      <button type="button" className="ghost small" onClick={() => (setEditing(null), setValue(''))}>
                        取消
                      </button>
                    </form>
                  )}
                </div>
                {editing !== p.keyName && (
                  <div className="key-actions">
                    <button type="button" className="ghost small" disabled={!canEdit} onClick={() => (setEditing(p.keyName), setValue(''))}>
                      {status?.configured ? '更换' : '设置'}
                    </button>
                    {status?.source === 'store' && (
                      <button type="button" className="ghost small danger" disabled={!canEdit} onClick={() => remove(p)}>
                        删除
                      </button>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {rows.all.length > rows.shown.length || showAll ? (
        <button type="button" className="link show-all" onClick={() => setShowAll(!showAll)}>
          {showAll ? '只看用到的' : `显示全部 ${rows.all.length} 个供应商`}
        </button>
      ) : null}
    </>
  )
}

// ---------------------------------------------------------------------------- endpoints

interface Draft {
  id: string
  name: string
  api: CustomProvider['api']
  baseURL: string
  models: string
  requiresKey: boolean
  contextWindow: string
}
const emptyDraft: Draft = { id: '', name: '', api: 'openai-completions', baseURL: 'http://host.docker.internal:11434/v1', models: '', requiresKey: false, contextWindow: '' }

function Endpoints({ settings, onSave }: { settings: SettingsResponse; onSave: (patch: { providers: Record<string, CustomProvider | null> }, done: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [problem, setProblem] = useState('')
  const entries = Object.entries(settings.providers)
  const inUse = split(settings.model).provider

  const edit = (id: string, p: CustomProvider) => {
    setEditingId(id)
    setProblem('')
    setDraft({ id, name: p.name, api: p.api, baseURL: p.baseURL, models: p.models.join(', '), requiresKey: p.requiresKey, contextWindow: p.contextWindow ? String(p.contextWindow) : '' })
  }

  const submit = async () => {
    if (!draft) return
    const id = draft.id.trim()
    const parsed = parseCustomProvider(id, {
      name: draft.name.trim() || id,
      api: draft.api,
      baseURL: draft.baseURL.trim(),
      models: draft.models.split(/[,，\s]+/),
      requiresKey: draft.requiresKey,
      ...(draft.contextWindow.trim() ? { contextWindow: Number(draft.contextWindow) } : {}),
    })
    if ('error' in parsed) return setProblem(parsed.error)
    if (editingId === null && settings.providers[id]) return setProblem(`已经有一个叫 ${id} 的端点了`)
    const ok = await onSave({ providers: { [id]: parsed } }, `端点 ${parsed.name} 已保存，agent 会重启以加载它`)
    if (ok) {
      setDraft(null)
      setEditingId(null)
    }
  }

  const remove = async (id: string, p: CustomProvider) => {
    if (id === inUse) return tell(`${p.name} 正在被当前模型使用，先切换到别的模型再删除。`)
    if (!(await ask(`删除端点 ${p.name}？`))) return
    await onSave({ providers: { [id]: null } }, `端点 ${p.name} 已删除`)
  }

  const canEdit = settings.agent.supported || !settings.agent.connected
  return (
    <>
      <h4>自定义端点</h4>
      <p className="conn-empty">接入任何兼容 OpenAI 接口的服务：Ollama、vLLM、LM Studio、硅基流动、通义、豆包、各种代理。agent 跑在 Mac app 里时，本机的服务直接用 localhost；跑在 docker 里时用 host.docker.internal。</p>
      {entries.length > 0 && (
        <ul className="perm-list">
          {entries.map(([id, p]) => (
            <li key={id} className="perm-row">
              <div className="perm-text">
                <div className="perm-title">
                  {p.name} <code>{id}</code>
                </div>
                <div className="perm-desc">
                  {p.baseURL} · {p.models.join(', ')}
                  {p.requiresKey ? ` · key：${customKeyName(id)}` : ''}
                </div>
              </div>
              <div className="key-actions">
                <button type="button" className="ghost small" onClick={() => edit(id, p)}>
                  编辑
                </button>
                <button type="button" className="ghost small danger" onClick={() => remove(id, p)}>
                  删除
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {draft ? (
        <form
          className="endpoint-form group"
          onSubmit={e => {
            e.preventDefault()
            void submit()
          }}
        >
          <label className="row-item">
            <span className="label">id</span>
            <input className="inline-input" value={draft.id} disabled={editingId !== null} placeholder="ollama" onChange={e => setDraft({ ...draft, id: e.target.value })} />
          </label>
          <label className="row-item">
            <span className="label">名称</span>
            <input className="inline-input" value={draft.name} placeholder="Ollama" onChange={e => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <label className="row-item">
            <span className="label">地址</span>
            <input className="inline-input" value={draft.baseURL} onChange={e => setDraft({ ...draft, baseURL: e.target.value })} />
          </label>
          <label className="row-item">
            <span className="label">协议</span>
            <select className="policy wide" value={draft.api} onChange={e => setDraft({ ...draft, api: e.target.value as CustomProvider['api'] })}>
              {CUSTOM_PROVIDER_APIS.map(a => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
          <label className="row-item">
            <span className="label">模型</span>
            <input className="inline-input" value={draft.models} placeholder="qwen3:8b, llama3.2" onChange={e => setDraft({ ...draft, models: e.target.value })} />
          </label>
          <label className="row-item">
            <span className="label">上下文长度</span>
            <input className="inline-input" value={draft.contextWindow} inputMode="numeric" placeholder="128000（可不填）" onChange={e => setDraft({ ...draft, contextWindow: e.target.value })} />
          </label>
          <label className="row-item checkbox-row">
            <span className="label">需要 API key</span>
            <input type="checkbox" checked={draft.requiresKey} onChange={e => setDraft({ ...draft, requiresKey: e.target.checked })} />
          </label>
          <div className="model-actions">
            <span className="field-hint bad">{problem}</span>
            <button type="button" className="ghost small" onClick={() => (setDraft(null), setEditingId(null), setProblem(''))}>
              取消
            </button>
            <button type="submit" className="primary small">
              保存
            </button>
          </div>
          {draft.requiresKey && <p className="conn-empty">保存后，在上面的 API key 里设置 {customKeyName(draft.id.trim() || 'id')}。</p>}
        </form>
      ) : (
        <button type="button" className="ghost small add-endpoint" disabled={!canEdit} onClick={() => (setDraft({ ...emptyDraft }), setEditingId(null), setProblem(''))}>
          添加端点
        </button>
      )}
    </>
  )
}
