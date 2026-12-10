// Models pane, after dsh's own: the providers the agent can talk to, one card each (status dot,
// 编辑), and 「+ 添加模型提供商」 with two tabs — a provider from the built-in catalog, or an
// endpoint of the user's own. Keys are write-only: typed here, handed to the agent through the
// server, never shown again. Which model (and reasoning effort) a conversation uses is picked next
// to the composer (components/ModelMenu.tsx), not here: efforts belong to models, not providers.
// The server keeps the settings; every device sees the same ones and a change from elsewhere
// refreshes this pane.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { CUSTOM_PROVIDER_ID, customKeyName, parseCustomProvider } from '@circle/client-core'
import { api, ask, tell, cleanError, type CustomProvider, type ModelEntry, type ModelInfo, type ModelsResponse, type ProviderInfo, type ProviderOverride, type RetryMode, type SettingsResponse } from '../bridge'
import { useToast } from '../toasts'

type Patch = Omit<Parameters<typeof api.updateSettings>[0], 'revision'>
type Save = (patch: Patch, done: string) => Promise<boolean>

/** "provider/model" → its halves, using the same provider ids GET /v1/models lists. */
export function splitModelRef(ref: string): { provider: string; model: string } {
  const slash = ref.indexOf('/')
  return slash < 0 ? { provider: '', model: ref } : { provider: ref.slice(0, slash), model: ref.slice(slash + 1) }
}

const tokens = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}K`)

/** Typed capacities: `128000`, `256K`, `1M` (decimal K and M). Blank: unset. NaN: unreadable. */
export function parseCapacity(text: string): number | undefined {
  const t = text.trim().toUpperCase()
  if (t === '') return undefined
  const m = /^(\d+(?:\.\d+)?)\s*([KM]?)$/.exec(t)
  if (!m) return NaN
  const n = Number(m[1]) * (m[2] === 'M' ? 1_000_000 : m[2] === 'K' ? 1000 : 1)
  return Number.isInteger(n) && n > 0 ? n : NaN
}
export function formatCapacity(n: number | undefined): string {
  if (!n) return ''
  if (n % 1_000_000 === 0) return `${n / 1_000_000}M`
  if (n % 1000 === 0) return `${n / 1000}K`
  return String(n)
}

/** What an HTTP header can carry: the server refuses anything else, so say so here. */
function keyProblem(key: string): string | undefined {
  const k = key.trim()
  if (k === '') return key === '' ? undefined : 'API 密钥不能只有空格'
  if (/^[A-Z][A-Z0-9_]*=/.test(k)) return '请只粘贴密钥本身，不要带 NAME= 前缀'
  if (/^(['"]).*\1$/.test(k)) return '请去掉密钥两边的引号'
  if (!/^[\x21-\x7E]+$/.test(k)) return 'API 密钥只能包含可见的英文字符，不能有空格'
  return undefined
}

const RETRY_LABELS: Array<[RetryMode | '', string]> = [
  ['', '默认（仅临时错误）'],
  ['normal', '仅临时错误'],
  ['always', '所有错误'],
]
const API_LABELS: Record<CustomProvider['api'], string> = {
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Google Gemini',
}

type Dot = 'ok' | 'missing' | null
/** Green: its key is set (or it needs none). Red: its key is known to be missing. None: unknown (agent offline). */
function keyDot(p: ProviderInfo, settings: SettingsResponse): Dot {
  if (!p.keyName) return 'ok'
  const status = settings.credentials?.[p.keyName]
  if (!status) return null
  return status.configured ? 'ok' : 'missing'
}

export function Models({ active }: { active: boolean }) {
  const toast = useToast()
  const [settings, setSettings] = useState<SettingsResponse | Error | null>(null)
  const [catalog, setCatalog] = useState<ModelsResponse | null>(null)
  /** The one card that is open: a provider id, 'add', or none. */
  const [open, setOpen] = useState<string | null>(null)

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

  const save: Save = async (patch, done) => {
    try {
      setSettings(await api.updateSettings({ revision: settings.revision, ...patch }))
      setCatalog(await api.models())
      if (done) toast('info', done)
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
      {!settings.agent.connected && <div className="conn-notice">agent 现在不在线。提供商可以先改好，它连上后生效；API 密钥要等它在线才能设置。</div>}
      {settings.agent.connected && !settings.agent.supported && <div className="conn-notice">agent 的镜像版本较旧，还不能在这里设置 API 密钥和提供商。请更新 circle-agent。</div>}
      {settings.lastError && <div className="conn-notice warn">上次切换没有成功，已回到之前的模型：{settings.lastError}</div>}
      <Providers settings={settings} catalog={catalog} open={open} setOpen={setOpen} onSave={save} onChanged={load} />
      <Compaction settings={settings} catalog={catalog} onSave={save} />
    </section>
  )
}

// ---------------------------------------------------------------------------- providers

function Providers({ settings, catalog, open, setOpen, onSave, onChanged }: { settings: SettingsResponse; catalog: ModelsResponse | null; open: string | null; setOpen: (id: string | null) => void; onSave: Save; onChanged: () => Promise<void> }) {
  const current = splitModelRef(settings.model).provider
  const providers = catalog?.providers ?? []
  // A provider is listed once the user can talk to it or touched it: its key is set, they changed
  // it, it is their own endpoint, or the current model runs on it.
  const configured = providers.filter(p => p.custom || p.overridden || p.id === current || (p.keyName && settings.credentials?.[p.keyName]?.configured))
  const dormant = providers.filter(p => !configured.includes(p))

  return (
    <>
      <h4>模型提供商</h4>
      <p className="conn-empty models-intro">填入各提供商的 API 密钥即可使用其模型。对话用哪个模型、推理强度多少，在输入框旁边选择。</p>
      {catalog && !catalog.complete && <p className="conn-empty">agent 在线时才能看到内置的提供商目录。</p>}
      <div className="provider-list">
        {configured.map(p => {
          const dot = keyDot(p, settings)
          const editing = open === p.id
          return (
            <div key={p.id} className={`provider-card${editing ? ' open' : ''}`}>
              <div className="provider-head">
                <span className="provider-name">{p.name}</span>
                {dot && <span className={`status-dot ${dot}`} title={dot === 'ok' ? (p.keyName ? 'API 密钥已设置' : '不需要 API 密钥') : 'API 密钥未设置'} />}
                {p.custom && <span className="tag">自定义</span>}
                {p.overridden && <span className="tag">已修改</span>}
                {p.id === current && <span className="chip">当前</span>}
                <span className="provider-spacer" />
                {!editing && (
                  <button type="button" className="ghost small" onClick={() => setOpen(p.id)}>
                    编辑
                  </button>
                )}
              </div>
              {editing &&
                (p.custom ? (
                  <CustomProviderEditor settings={settings} provider={p} taken={providers.map(x => x.id)} onSave={onSave} onChanged={onChanged} onClose={() => setOpen(null)} />
                ) : (
                  <BuiltInEditor settings={settings} provider={p} onSave={onSave} onChanged={onChanged} onClose={() => setOpen(null)} />
                ))}
            </div>
          )
        })}
      </div>
      {open === 'add' ? (
        <AddProvider settings={settings} dormant={dormant} taken={providers.map(p => p.id)} onSave={onSave} onChanged={onChanged} onClose={() => setOpen(null)} />
      ) : (
        <button type="button" className="add-provider" onClick={() => setOpen('add')}>
          <span aria-hidden>＋</span> 添加模型提供商
        </button>
      )}
    </>
  )
}

function AddProvider({ settings, dormant, taken, onSave, onChanged, onClose }: { settings: SettingsResponse; dormant: ProviderInfo[]; taken: string[]; onSave: Save; onChanged: () => Promise<void>; onClose: () => void }) {
  const [tab, setTab] = useState<'catalog' | 'custom'>(dormant.length > 0 ? 'catalog' : 'custom')
  const sorted = useMemo(() => [...dormant].sort((a, b) => a.name.localeCompare(b.name)), [dormant])
  const [picked, setPicked] = useState(sorted[0]?.id ?? '')
  const provider = sorted.find(p => p.id === picked)
  return (
    <div className="provider-add">
      <div className="seg" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'catalog'} className={tab === 'catalog' ? 'on' : ''} onClick={() => setTab('catalog')}>
          第三方模型提供商
        </button>
        <button type="button" role="tab" aria-selected={tab === 'custom'} className={tab === 'custom' ? 'on' : ''} onClick={() => setTab('custom')}>
          自定义模型 API
        </button>
      </div>
      {tab === 'catalog' ? (
        <>
          <p className="form-note">从内置目录中选择 OpenAI、Anthropic、Gemini、Kimi 等提供商，填入其 API 密钥即可使用。</p>
          {sorted.length === 0 ? (
            <p className="form-note">内置目录里的提供商都已经在上面了。{settings.agent.connected ? '' : 'agent 在线时才能看到内置目录。'}</p>
          ) : (
            <>
              <label className="field">
                <span>提供商</span>
                <select className="field-select" value={picked} onChange={e => setPicked(e.target.value)}>
                  {sorted.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              {provider && <BuiltInEditor key={provider.id} settings={settings} provider={provider} adding onSave={onSave} onChanged={onChanged} onClose={onClose} />}
            </>
          )}
          {sorted.length === 0 && (
            <div className="form-actions">
              <button type="button" className="ghost" onClick={onClose}>
                取消
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="form-note">连接中转站、自部署服务（Ollama、vLLM、LM Studio…）或其他兼容 OpenAI / Anthropic / Gemini 协议的接口，需填写 API 地址、协议和模型。agent 跑在 Mac app 里时本机服务用 localhost，跑在 docker 里时用 host.docker.internal。</p>
          <CustomProviderEditor settings={settings} taken={taken} onSave={onSave} onChanged={onChanged} onClose={onClose} />
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------- built-in provider

function sameEntries(a: ModelEntry[] | undefined, b: ModelEntry[] | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

/** The rows a model list shows for a provider's models. */
const entriesOf = (models: ModelInfo[]): ModelEntry[] => models.map(m => ({ id: m.id, ...(m.name && m.name !== m.id ? { name: m.name } : {}), ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}), ...(m.maxTokens ? { maxTokens: m.maxTokens } : {}) }))

function BuiltInEditor({ settings, provider, adding = false, onSave, onChanged, onClose }: { settings: SettingsResponse; provider: ProviderInfo; adding?: boolean; onSave: Save; onChanged: () => Promise<void>; onClose: () => void }) {
  const toast = useToast()
  const override: ProviderOverride = settings.overrides?.[provider.id] ?? {}
  const status = provider.keyName ? settings.credentials?.[provider.keyName] : undefined
  const [key, setKey] = useState('')
  const [baseURL, setBaseURL] = useState(override.baseURL ?? '')
  const [retry, setRetry] = useState<RetryMode | ''>(override.retry ?? '')
  /** null: the built-in catalog. */
  const [models, setModels] = useState<ModelEntry[] | null>(() => (override.models ? storedEntries(override.models) : null))
  const [more, setMore] = useState(!!(override.baseURL || override.retry || override.models))
  const [busy, setBusy] = useState(false)
  const canKey = settings.agent.connected && settings.agent.supported
  const problem = keyProblem(key)
  const modelProblem = models ? modelsProblem(models) : undefined

  const next: ProviderOverride = {
    ...(baseURL.trim() ? { baseURL: baseURL.trim() } : {}),
    ...(retry ? { retry } : {}),
    ...(models && models.filter(m => m.id.trim()).length > 0 ? { models: cleanEntries(models) } : {}),
  }
  const overrideChanged = JSON.stringify(next) !== JSON.stringify(override)
  const dirty = key.trim() !== '' || overrideChanged || adding

  const submit = async () => {
    if (problem || modelProblem) return
    setBusy(true)
    try {
      if (overrideChanged && !(await onSave({ overrides: { [provider.id]: Object.keys(next).length > 0 ? next : null } }, ''))) return
      if (key.trim() && provider.keyName) {
        await api.setCredential(provider.keyName, key.trim())
        await onChanged()
      }
      toast('info', adding ? `已添加 ${provider.name}` : `${provider.name} 已保存${overrideChanged ? '，agent 会在空闲时重启生效' : ''}`)
      onClose()
    } catch (error) {
      toast('error', cleanError(error))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    const stored = status?.source === 'store'
    if (splitModelRef(settings.model).provider === provider.id) return tell(`${provider.name} 正在被当前模型使用，先在输入框旁边换到别的模型再移除。`)
    if (!(await ask(`移除 ${provider.name}？${stored ? '会删除 Circle 存的 API 密钥，' : ''}${settings.overrides?.[provider.id] ? '自定义设置恢复为默认。' : ''}`))) return
    setBusy(true)
    try {
      if (settings.overrides?.[provider.id] && !(await onSave({ overrides: { [provider.id]: null } }, ''))) return
      if (stored && provider.keyName) await api.deleteCredential(provider.keyName)
      await onChanged()
      toast('info', `已移除 ${provider.name}`)
      onClose()
    } catch (error) {
      toast('error', cleanError(error))
    } finally {
      setBusy(false)
    }
  }

  const keyPlaceholder = !provider.keyName
    ? '不需要 API 密钥'
    : status?.configured
      ? status.source === 'env'
        ? `使用 agent 环境变量 ${provider.keyName}${status.hint ? ` ${status.hint}` : ''}（填写则改用这个）`
        : `已设置${status.hint ? ` ${status.hint}` : ''}（留空保持不变）`
      : `留空使用环境认证（${provider.keyName}）`

  return (
    <div className="provider-form">
      {provider.keyName && (
        <label className="field">
          <span>API 密钥</span>
          <input type="password" autoComplete="off" spellCheck={false} value={key} disabled={!canKey} placeholder={keyPlaceholder} onChange={e => setKey(e.target.value)} />
          {problem ? (
            <span className="field-note bad">{problem}</span>
          ) : !canKey ? (
            <span className="field-note">agent 在线时才能设置 API 密钥。</span>
          ) : status && !status.configured && key.trim() === '' ? (
            <span className="field-note warn">未检测到环境变量。请填写 API 密钥，或在 agent 的环境里设置 {provider.keyName}。</span>
          ) : null}
        </label>
      )}
      <Disclosure open={more} onToggle={() => setMore(!more)} label="自定义设置">
        <label className="field">
          <span>API 地址</span>
          <input value={baseURL} spellCheck={false} placeholder={provider.baseURL ?? '由提供方配置地址'} onChange={e => setBaseURL(e.target.value)} />
          <span className="field-note">留空使用默认地址{provider.baseURL ? `：${provider.baseURL}` : ''}。可以改成中转站或区域端点，协议保持不变。</span>
        </label>
        <RetryField value={retry} onChange={setRetry} />
        <ModelListEditor
          models={models}
          builtIn={entriesOf(provider.overridden && override.models ? [] : provider.models)}
          builtInCount={provider.overridden && override.models ? undefined : provider.models.length}
          onChange={setModels}
          problem={modelProblem}
          discover={() => api.discoverModels({ provider: provider.id, ...(baseURL.trim() ? { baseURL: baseURL.trim() } : {}), ...(key.trim() && !problem ? { key: key.trim() } : {}) })}
          canDiscover={canKey}
        />
      </Disclosure>
      <div className="form-actions">
        {!adding && (provider.overridden || status?.source === 'store') && (
          <button type="button" className="ghost danger" disabled={busy} onClick={remove}>
            移除
          </button>
        )}
        <span className="provider-spacer" />
        <button type="button" className="ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="primary" disabled={busy || !dirty || !!problem || !!modelProblem || (adding && !key.trim() && !overrideChanged && !status?.configured)} onClick={submit}>
          {busy ? '保存中…' : '保存'}
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------- custom provider

function CustomProviderEditor({ settings, provider, taken, onSave, onChanged, onClose }: { settings: SettingsResponse; provider?: ProviderInfo; taken: string[]; onSave: Save; onChanged: () => Promise<void>; onClose: () => void }) {
  const toast = useToast()
  const stored = provider ? settings.providers[provider.id] : undefined
  const editing = provider !== undefined
  const status = provider?.keyName ? settings.credentials?.[provider.keyName] : undefined
  const [id, setId] = useState(provider?.id ?? '')
  const [name, setName] = useState(stored?.name ?? '')
  const [baseURL, setBaseURL] = useState(stored?.baseURL ?? '')
  const [protocol, setProtocol] = useState<CustomProvider['api']>(stored?.api ?? 'openai-completions')
  const [key, setKey] = useState('')
  const [requiresKey, setRequiresKey] = useState(stored?.requiresKey ?? false)
  const [retry, setRetry] = useState<RetryMode | ''>(stored?.retry ?? '')
  const [contextWindow, setContextWindow] = useState(formatCapacity(stored?.contextWindow))
  const [models, setModels] = useState<ModelEntry[]>(() => storedEntries(stored?.models))
  const [more, setMore] = useState(!!(stored?.retry || stored?.contextWindow))
  const [busy, setBusy] = useState(false)
  const canKey = settings.agent.connected && settings.agent.supported

  const slug = id.trim()
  const idProblem = editing ? undefined : slug === '' ? undefined : !CUSTOM_PROVIDER_ID.test(slug) ? '以小写字母开头，只用小写字母、数字和 -' : taken.includes(slug) ? `已经有一个叫 ${slug} 的提供商了` : undefined
  const problem = keyProblem(key)
  const window = parseCapacity(contextWindow)
  const modelProblem = modelsProblem(models)
  const listed = cleanEntries(models)
  const ready = slug !== '' && !idProblem && baseURL.trim() !== '' && listed.length > 0 && !problem && !modelProblem && !Number.isNaN(window)

  const submit = async () => {
    if (!ready) return
    const needsKey = key.trim() !== '' || (editing && requiresKey)
    const parsed = parseCustomProvider(slug, {
      name: name.trim() || slug,
      api: protocol,
      baseURL: baseURL.trim(),
      models: listed,
      requiresKey: needsKey,
      ...(window ? { contextWindow: window } : {}),
      ...(stored?.maxTokens ? { maxTokens: stored.maxTokens } : {}),
      ...(retry ? { retry } : {}),
    })
    if ('error' in parsed) return toast('error', parsed.error)
    setBusy(true)
    try {
      const changed = JSON.stringify(parsed) !== JSON.stringify(stored)
      // The route first: the server takes a key only for a provider that uses it.
      if (changed && !(await onSave({ providers: { [slug]: parsed } }, ''))) return
      if (key.trim()) {
        try {
          await api.setCredential(customKeyName(slug), key.trim())
        } catch (error) {
          toast('error', `${parsed.name} 已${editing ? '保存' : '创建'}，但 API 密钥没存上：${cleanError(error)}。请点「编辑」再填一次。`)
          await onChanged()
          onClose()
          return
        }
        await onChanged()
      }
      toast('info', `${parsed.name} 已${editing ? '保存' : '创建'}${changed ? '，agent 会重启以加载它' : ''}`)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!provider || !stored) return
    if (splitModelRef(settings.model).provider === provider.id) return tell(`${stored.name} 正在被当前模型使用，先在输入框旁边换到别的模型再删除。`)
    if (!(await ask(`删除提供商 ${stored.name}？`))) return
    setBusy(true)
    try {
      if (!(await onSave({ providers: { [provider.id]: null } }, `已删除 ${stored.name}`))) return
      if (status?.source === 'store' && provider.keyName) await api.deleteCredential(provider.keyName).catch(() => undefined)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="provider-form">
      <label className="field">
        <span>Provider ID</span>
        <input value={id} disabled={editing} spellCheck={false} placeholder="acme-gateway" onChange={e => setId(e.target.value)} />
        <span className={`field-note${idProblem ? ' bad' : ''}`}>{idProblem ?? '以小写字母开头的标识，在请求中唯一标识该提供商，并用于派生凭据名。'}</span>
      </label>
      <label className="field">
        <span>显示名称</span>
        <input value={name} placeholder={slug || '显示名称'} onChange={e => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>API 地址</span>
        <input value={baseURL} spellCheck={false} placeholder="https://gateway.example/v1" onChange={e => setBaseURL(e.target.value)} />
      </label>
      <label className="field">
        <span>API 协议</span>
        <select className="field-select" value={protocol} onChange={e => setProtocol(e.target.value as CustomProvider['api'])}>
          {(Object.keys(API_LABELS) as CustomProvider['api'][]).map(a => (
            <option key={a} value={a}>
              {API_LABELS[a]}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>API 密钥</span>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          disabled={!canKey}
          placeholder={status?.configured ? `已设置${status.hint ? ` ${status.hint}` : ''}（留空保持不变）` : '输入 API 密钥（本地服务通常不需要）'}
          onChange={e => setKey(e.target.value)}
        />
        {problem ? <span className="field-note bad">{problem}</span> : !canKey ? <span className="field-note">agent 在线时才能设置 API 密钥。</span> : null}
      </label>
      <Disclosure open={more} onToggle={() => setMore(!more)} label="自定义设置">
        <RetryField value={retry} onChange={setRetry} />
        <label className="field">
          <span>默认上下文长度</span>
          <input value={contextWindow} inputMode="numeric" placeholder="128K" onChange={e => setContextWindow(e.target.value)} />
          <span className={`field-note${Number.isNaN(window) ? ' bad' : ''}`}>{Number.isNaN(window) ? '写成 128000、128K 或 1M' : '模型自己没写上下文长度时用这个。'}</span>
        </label>
        {editing && (
          <label className="field check">
            <input type="checkbox" checked={requiresKey || key.trim() !== ''} disabled={key.trim() !== ''} onChange={e => setRequiresKey(e.target.checked)} />
            <span>请求时带 API 密钥（{customKeyName(slug || 'id')}）</span>
          </label>
        )}
      </Disclosure>
      <ModelListEditor
        models={models}
        onChange={list => setModels(list ?? [])}
        problem={modelProblem}
        emptyNote="至少添加一个模型。"
        discover={() => api.discoverModels({ ...(editing ? { provider: slug } : {}), api: protocol, baseURL: baseURL.trim(), ...(key.trim() && !problem ? { key: key.trim() } : {}) })}
        canDiscover={canKey && baseURL.trim() !== ''}
      />
      <div className="form-actions">
        {editing && (
          <button type="button" className="ghost danger" disabled={busy} onClick={remove}>
            删除
          </button>
        )}
        <span className="provider-spacer" />
        <button type="button" className="ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="primary" disabled={busy || !ready} onClick={submit}>
          {busy ? '保存中…' : editing ? '保存' : '创建提供商'}
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------- shared fields

function Disclosure({ open, onToggle, label, children }: { open: boolean; onToggle: () => void; label: string; children: React.ReactNode }) {
  return (
    <div className="disclosure">
      <button type="button" className="disclosure-head" aria-expanded={open} onClick={onToggle}>
        <span className={`chev${open ? ' open' : ''}`} aria-hidden>
          ›
        </span>
        {label}
      </button>
      {open && <div className="disclosure-body">{children}</div>}
    </div>
  )
}

function RetryField({ value, onChange }: { value: RetryMode | ''; onChange: (v: RetryMode | '') => void }) {
  return (
    <label className="field">
      <span>重试策略</span>
      <select className="field-select" value={value} onChange={e => onChange(e.target.value as RetryMode | '')}>
        {RETRY_LABELS.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
      <span className="field-note">临时错误是限流、过载和断线；「所有错误」会一直重试，直到成功或你停下这一轮。</span>
    </label>
  )
}

/** Model lists saved before entries (or served by an older gateway) are plain strings. */
const storedEntries = (models: readonly (ModelEntry | string)[] | undefined): ModelEntry[] =>
  (models ?? []).flatMap(m => (typeof m === 'string' ? [{ id: m }] : m && typeof m.id === 'string' ? [m] : []))

const cleanEntries = (models: ModelEntry[]): ModelEntry[] =>
  models
    .filter(m => m.id.trim() !== '')
    .map(m => ({ id: m.id.trim(), ...(m.name?.trim() ? { name: m.name.trim() } : {}), ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}), ...(m.maxTokens ? { maxTokens: m.maxTokens } : {}) }))

function modelsProblem(models: ModelEntry[]): string | undefined {
  const seen = new Set<string>()
  for (const m of models) {
    const id = m.id.trim()
    if (id === '') continue
    if (/\s/.test(id)) return `模型 ID「${id}」不能有空格`
    if (seen.has(id)) return `模型 ID「${id}」重复了`
    seen.add(id)
    if (Number.isNaN(m.contextWindow) || Number.isNaN(m.maxTokens)) return `${id} 的容量写成 128000、128K 或 1M`
  }
  return undefined
}

/**
 * A provider's model catalog. `models` null means the built-in one (shown from `builtIn`); the
 * first edit copies it into the user's own list, and 恢复默认模型 goes back.
 */
function ModelListEditor({
  models,
  builtIn,
  builtInCount,
  onChange,
  problem,
  emptyNote,
  discover,
  canDiscover,
}: {
  models: ModelEntry[] | null
  builtIn?: ModelEntry[]
  builtInCount?: number
  onChange: (models: ModelEntry[] | null) => void
  problem?: string
  emptyNote?: string
  discover: () => Promise<{ models: ModelEntry[] }>
  canDiscover: boolean
}) {
  const toast = useToast()
  const [expanded, setExpanded] = useState<number | null>(null)
  const [found, setFound] = useState<{ models: ModelEntry[]; picked: Set<string> } | null>(null)
  const [fetching, setFetching] = useState(false)
  const inherited = models === null
  const rows = models ?? builtIn ?? []
  const own = (): ModelEntry[] => (models ?? builtIn ?? []).map(m => ({ ...m }))
  const edit = (i: number, patch: Partial<ModelEntry>) => {
    const list = own()
    list[i] = { ...list[i]!, ...patch }
    onChange(list)
  }

  const fetchModels = async () => {
    setFetching(true)
    try {
      const { models: listed } = await discover()
      if (listed.length === 0) toast('info', '这个端点没有列出任何模型，可以手动添加。')
      const have = new Set(rows.map(m => m.id))
      setFound({ models: listed, picked: new Set(listed.filter(m => !have.has(m.id)).map(m => m.id)) })
    } catch (error) {
      toast('error', `获取模型失败：${cleanError(error)}`)
    } finally {
      setFetching(false)
    }
  }
  const adopt = () => {
    if (!found) return
    const list = own()
    for (const m of found.models) {
      if (!found.picked.has(m.id)) continue
      const at = list.findIndex(x => x.id === m.id)
      if (at < 0) list.push(m)
    }
    onChange(list)
    setFound(null)
  }

  return (
    <div className="model-catalog">
      <div className="model-catalog-head">
        <div>
          <div className="model-catalog-title">模型目录</div>
          <div className="field-note">{inherited ? `使用内置目录${builtInCount !== undefined ? `（${builtInCount} 个模型）` : ''}` : builtIn ? '已自定义模型目录' : `${rows.length} 个模型`}</div>
        </div>
        <span className="provider-spacer" />
        {builtIn && !inherited && (
          <button type="button" className="link" onClick={() => (onChange(null), setExpanded(null))}>
            恢复默认模型
          </button>
        )}
        <button type="button" className="link" disabled={!canDiscover || fetching} onClick={fetchModels}>
          {fetching ? '获取中…' : '获取可用模型'}
        </button>
      </div>
      {found && (
        <div className="model-found">
          <div className="model-found-head">
            <span>端点列出了 {found.models.length} 个模型，勾选要加入目录的：</span>
            <button type="button" className="link" onClick={() => setFound({ ...found, picked: found.picked.size === found.models.length ? new Set() : new Set(found.models.map(m => m.id)) })}>
              {found.picked.size === found.models.length ? '全不选' : '全选'}
            </button>
          </div>
          <ul>
            {found.models.map(m => {
              const listed = rows.some(r => r.id === m.id)
              return (
                <li key={m.id}>
                  <label className="field check">
                    <input
                      type="checkbox"
                      checked={found.picked.has(m.id)}
                      disabled={listed}
                      onChange={e => {
                        const picked = new Set(found.picked)
                        if (e.target.checked) picked.add(m.id)
                        else picked.delete(m.id)
                        setFound({ ...found, picked })
                      }}
                    />
                    <span>
                      {m.id}
                      {m.name ? <span className="muted"> · {m.name}</span> : null}
                      {m.contextWindow ? <span className="muted"> · {tokens(m.contextWindow)}</span> : null}
                      {listed ? <span className="muted">（已在目录）</span> : null}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          <div className="form-actions">
            <button type="button" className="ghost small" onClick={() => setFound(null)}>
              取消
            </button>
            <button type="button" className="primary small" disabled={found.picked.size === 0} onClick={adopt}>
              加入 {found.picked.size} 个
            </button>
          </div>
        </div>
      )}
      {rows.length === 0 ? (
        <div className="model-empty">{emptyNote ?? '没有模型时使用内置目录。'}</div>
      ) : (
        <ul className="model-rows">
          {rows.map((m, i) => (
            <li key={i} className="model-row">
              <div className="model-row-main">
                <input className="model-id" value={m.id} spellCheck={false} placeholder="模型 ID" aria-label="模型 ID" onChange={e => edit(i, { id: e.target.value })} />
                <input className="model-name" value={m.name ?? ''} placeholder={m.id || '显示名称'} aria-label="显示名称" onChange={e => edit(i, { name: e.target.value })} />
                <button type="button" className="icon" aria-label="容量" aria-expanded={expanded === i} title="上下文窗口与输出上限" onClick={() => setExpanded(expanded === i ? null : i)}>
                  <span className={`chev${expanded === i ? ' open' : ''}`}>›</span>
                </button>
                <button
                  type="button"
                  className="icon"
                  aria-label={`删除 ${m.id}`}
                  title="删除"
                  onClick={() => {
                    const list = own()
                    list.splice(i, 1)
                    onChange(list)
                    setExpanded(null)
                  }}
                >
                  ×
                </button>
              </div>
              {expanded === i && <Capacities entry={m} onChange={patch => edit(i, patch)} />}
            </li>
          ))}
        </ul>
      )}
      {problem && <span className="field-note bad">{problem}</span>}
      <button type="button" className="ghost small add-model" onClick={() => onChange([...own(), { id: '' }])}>
        ＋ 添加模型
      </button>
    </div>
  )
}

function Capacities({ entry, onChange }: { entry: ModelEntry; onChange: (patch: Partial<ModelEntry>) => void }) {
  const [context, setContext] = useState(formatCapacity(entry.contextWindow))
  const [output, setOutput] = useState(formatCapacity(entry.maxTokens))
  return (
    <div className="model-row-more">
      <label className="field">
        <span>上下文窗口</span>
        <input
          value={context}
          placeholder="继承"
          onChange={e => {
            setContext(e.target.value)
            onChange({ contextWindow: parseCapacity(e.target.value) })
          }}
        />
      </label>
      <label className="field">
        <span>最大输出</span>
        <input
          value={output}
          placeholder="继承"
          onChange={e => {
            setOutput(e.target.value)
            onChange({ maxTokens: parseCapacity(e.target.value) })
          }}
        />
      </label>
    </div>
  )
}

// ---------------------------------------------------------------------------- compaction

type CompactAt = NonNullable<SettingsResponse['compactAt']>
const COMPACT_POINTS: CompactAt[] = [300_000, 400_000, 500_000, 1_000_000]

/**
 * When a long conversation is summarised to make room. Earlier means cheaper, faster turns (and
 * scheduled tasks in subagents stay small); later keeps more of the conversation word for word.
 */
type CompactPatch = { compactAt?: CompactAt | null; idleCompactHours?: IdleHours | null; compactModel?: string | null }
type IdleHours = NonNullable<SettingsResponse['idleCompactHours']>
const IDLE_HOURS: IdleHours[] = [1, 2, 4, 8, 12, 24]
const SAME_MODEL = ''

function Compaction({ settings, catalog, onSave }: { settings: SettingsResponse; catalog: ModelsResponse | null; onSave: (patch: CompactPatch, done: string) => Promise<boolean> }) {
  const [saving, setSaving] = useState(false)
  const value = settings.compactAt ?? ''
  const { provider, model } = splitModelRef(settings.model)
  const window = catalog?.providers.find(p => p.id === provider)?.models.find(m => m.id === model)?.contextWindow
  const idle = settings.idleCompactHours ?? 4
  const summaryModel = settings.compactModel ?? SAME_MODEL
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
                    {m.name || m.id}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      </div>
      <p className="field-hint">
        对话越过这个长度时，较早的部分会被总结成一段摘要，最近的对话原样保留。压得早，每轮更快更省、子任务也不容易撑满；压得晚，记得的原话更多。
        你离开一阵之后（从你最后一条消息算），Circle 也会趁空闲先压缩一次，回来时第一条消息就从短的上下文开始。写摘要默认用对话模型（能复用它的缓存）；换成便宜的模型更省，但摘要可能粗一些。
        {settings.compactAt && window && settings.compactAt >= window * 0.9 ? ` 当前模型的窗口是 ${tokens(window)}，会在装满之前就压缩。` : ''}
      </p>
    </>
  )
}
