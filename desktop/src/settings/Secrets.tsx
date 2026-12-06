// 设置 → 密钥: the user's site logins. A list, one login's page (sites, account, whether the agent
// asks first), and the add / edit form. Values travel end-to-end encrypted to the agent's
// browserd and stay there; this page only ever gets their metadata back. The model never sees a
// value: it can only ask the browser to type one, by its handle, on a site it is bound to.
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ask, cleanError, type SecretInfo, type SecretPolicy } from '../bridge'
import { LoginFields, maskAccount, parseSites, siteLabel, type LoginDraft } from '../credentials'
import { timeOf } from '../format'
import { CheckIcon, ChevronIcon, GlobeIcon } from '../icons'
import { useToast } from '../toasts'

export interface PaneHead {
  title: string
  back: () => void
}

const POLICIES: Array<{ value: SecretPolicy; title: string; desc: string }> = [
  { value: 'auto', title: '自动使用', desc: 'agent 在这些网站上直接填入，不另外问你' },
  { value: 'ask', title: '每次先问我', desc: '要填入时先弹卡片，你允许后几分钟内可以用' },
]

type View = { kind: 'list' } | { kind: 'detail'; id: string } | { kind: 'edit'; id?: string }

interface EditDraft extends LoginDraft {
  name: string
  removeTotp: boolean
}

export function Secrets({ onHead }: { onHead: (head: PaneHead | null) => void }) {
  const toast = useToast()
  const [secrets, setSecrets] = useState<SecretInfo[] | Error | null>(null)
  const [view, setView] = useState<View>({ kind: 'list' })

  const load = useCallback(async () => {
    try {
      setSecrets(await api.secrets())
    } catch (e) {
      setSecrets(e instanceof Error ? e : new Error(String(e)))
    }
  }, [])
  useEffect(() => void load(), [load])

  const list = Array.isArray(secrets) ? secrets : []
  const current = view.kind !== 'list' && view.id ? list.find(s => s.id === view.id) : undefined
  useEffect(() => {
    if (view.kind === 'detail' && current) onHead({ title: current.name, back: () => setView({ kind: 'list' }) })
    else if (view.kind === 'edit') onHead({ title: current ? '编辑登录信息' : '添加登录信息', back: () => setView(current ? { kind: 'detail', id: current.id } : { kind: 'list' }) })
    else onHead(null)
  }, [view, current, onHead])
  useEffect(() => () => onHead(null), [onHead])

  const replace = (secret: SecretInfo) => setSecrets(list.some(s => s.id === secret.id) ? list.map(s => (s.id === secret.id ? secret : s)) : [...list, secret])

  if (view.kind === 'edit') {
    return (
      <EditForm
        secret={current}
        onCancel={() => setView(current ? { kind: 'detail', id: current.id } : { kind: 'list' })}
        onSaved={secret => {
          replace(secret)
          setView({ kind: 'detail', id: secret.id })
          toast('info', `已保存「${secret.name}」`)
        }}
      />
    )
  }

  if (view.kind === 'detail' && current) {
    return (
      <Detail
        secret={current}
        onEdit={() => setView({ kind: 'edit', id: current.id })}
        onChanged={replace}
        onDeleted={() => {
          setSecrets(list.filter(s => s.id !== current.id))
          setView({ kind: 'list' })
        }}
      />
    )
  }

  return (
    <section className="pane">
      <div className="secrets-intro">
        <p className="muted">保存网站的账号密码，供 agent 登录时使用。传输经端到端加密，中继看不到；它们加密后存在你的 agent 里，模型拿不到，只能请浏览器在绑定的网站上填入。能控制 agent 所在机器的人仍可能取得它们。</p>
        <button type="button" className="primary small" onClick={() => setView({ kind: 'edit' })}>
          添加
        </button>
      </div>
      <h4>已保存的登录信息</h4>
      {secrets === null ? (
        <p className="muted">加载中…</p>
      ) : secrets instanceof Error ? (
        <p className="muted">读取失败：{cleanError(secrets)}</p>
      ) : list.length === 0 ? (
        <p className="secrets-empty muted">还没有。agent 需要登录某个网站时，也会在对话里弹卡片请你填写。</p>
      ) : (
        <ul className="vault-list">
          {list.map(secret => (
            <li key={secret.id}>
              <button type="button" className="vault-row" onClick={() => setView({ kind: 'detail', id: secret.id })}>
                <GlobeIcon />
                <span className="vault-text">
                  <span className="vault-title">{secret.name}</span>
                  <span className="vault-sub">{[maskAccount(secret.username), secret.origins.map(siteLabel).join('、')].filter(Boolean).join(' · ')}</span>
                </span>
                {secret.policy === 'ask' && <span className="chip">先问我</span>}
                <ChevronIcon open={false} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Detail({ secret, onEdit, onChanged, onDeleted }: { secret: SecretInfo; onEdit: () => void; onChanged: (s: SecretInfo) => void; onDeleted: () => void }) {
  const toast = useToast()
  const [saving, setSaving] = useState(false)

  const setPolicy = async (policy: SecretPolicy) => {
    if (policy === secret.policy || saving) return
    setSaving(true)
    try {
      onChanged(await api.setSecret(secret.id, { policy }))
    } catch (e) {
      toast('error', cleanError(e))
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!(await ask(`删除「${secret.name}」？agent 之后就不能再用它登录了。`))) return
    try {
      await api.deleteSecret(secret.id)
      onDeleted()
    } catch (e) {
      toast('error', cleanError(e))
    }
  }

  return (
    <section className="pane">
      <div className="vault-group vault-sites">
        {secret.origins.map((origin, i) => (
          <div className="vault-line" key={origin}>
            <GlobeIcon />
            <span className="vault-value grow">{siteLabel(origin)}</span>
            {i === 0 && (
              <button type="button" className="link" onClick={onEdit}>
                编辑
              </button>
            )}
          </div>
        ))}
      </div>

      <h4>登录信息</h4>
      <div className="vault-group">
        <div className="vault-line">
          <span className="vault-key">账号</span>
          <span className="vault-value">{secret.username || <span className="muted">（无）</span>}</span>
        </div>
        <div className="vault-line">
          <span className="vault-key">密码</span>
          {/* Nothing of the password, not even its length or last characters: always the same dots. */}
          <span className="vault-value dots" aria-label="已保存">
            ••••••••
          </span>
        </div>
        <div className="vault-line">
          <span className="vault-key">两步验证</span>
          <span className="vault-value muted">{secret.hasTotp ? '已设置' : '未设置'}</span>
        </div>
      </div>

      <h4>agent 权限</h4>
      <div className="vault-group" role="radiogroup" aria-label="agent 权限">
        {POLICIES.map(p => (
          <button key={p.value} type="button" role="radio" aria-checked={secret.policy === p.value} className="vault-line choice-line" disabled={saving} onClick={() => setPolicy(p.value)}>
            <span className="vault-text">
              <span className="vault-title">{p.title}</span>
              <span className="vault-sub">{p.desc}</span>
            </span>
            {secret.policy === p.value && <CheckIcon />}
          </button>
        ))}
      </div>
      <p className="muted small vault-note">
        {secret.lastUsedAt ? `上次在 ${siteLabel(secret.lastUsedOn ?? '')} 使用 · ${timeOf(secret.lastUsedAt)}` : '还没用过'} · agent 用句柄 <code>{secret.id}</code> 指代它
      </p>

      <div className="vault-group">
        <button type="button" className="vault-line danger-line" onClick={remove}>
          删除
        </button>
      </div>
    </section>
  )
}

function EditForm({ secret, onCancel, onSaved }: { secret?: SecretInfo; onCancel: () => void; onSaved: (s: SecretInfo) => void }) {
  const [draft, setDraft] = useState<EditDraft>({
    name: secret?.name ?? '',
    sites: secret ? secret.origins.map(siteLabel).join('\n') : '',
    username: secret?.username ?? '',
    password: '',
    totpSeed: '',
    removeTotp: false,
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<EditDraft>) => setDraft({ ...draft, ...patch })

  const save = async (event: FormEvent) => {
    event.preventDefault()
    const origins = parseSites(draft.sites)
    if (origins.length === 0) return setError('至少填一个网站，例如 ntu.edu.sg 或 *.ntu.edu.sg')
    if (!secret && !draft.password) return setError('请填写密码')
    setError('')
    setBusy(true)
    const firstHost = origins[0]!.replace(/^[a-z]+:\/\/(\*\.)?/, '')
    const input = {
      name: draft.name.trim() || firstHost,
      origins,
      username: draft.username,
      ...(draft.password ? { password: draft.password } : {}),
      ...(draft.removeTotp ? { totpSeed: null } : draft.totpSeed.trim() ? { totpSeed: draft.totpSeed.trim() } : {}),
    }
    try {
      onSaved(secret ? await api.setSecret(secret.id, input) : await api.createSecret(input))
    } catch (e) {
      setError(cleanError(e))
      setBusy(false)
    }
  }

  return (
    <section className="pane">
      <form className="vault-form" autoComplete="off" onSubmit={save}>
        <LoginFields draft={draft} onChange={set} focus={secret ? 'username' : 'sites'} passwordPlaceholder={secret ? '不修改就留空' : '密码'} />
        <p className="muted small vault-note">网站一行一个；*.ntu.edu.sg 表示这个域名和它的子域名。只有页面的真实网址在这些网站里，浏览器才会填入。</p>
        <label className="vault-name">
          名称（可选）
          <input value={draft.name} placeholder={parseSites(draft.sites)[0]?.replace(/^[a-z]+:\/\/(\*\.)?/, '') ?? 'NTU 账号'} onChange={e => set({ name: e.target.value })} />
        </label>
        {secret?.hasTotp && (
          <label className="inline-check">
            <input type="checkbox" checked={draft.removeTotp} onChange={e => set({ removeTotp: e.target.checked })} /> 删除两步验证密钥
          </label>
        )}
        {error && <div className="setup-error">{error}</div>}
        <div className="form-actions">
          <button type="button" className="ghost" onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </form>
    </section>
  )
}
