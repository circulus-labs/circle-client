// Logins the user gives the agent: the form shared by 设置 → 密钥 and the chat's credential card,
// the dialog a credential card opens, and how a login is shown (site names, masked accounts).
// Values go out end-to-end encrypted to the agent's browserd and never come back.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, cleanError, type CredentialCard } from './bridge'
import { CloseIcon, EyeIcon, VaultIcon } from './icons'

/** "https://*.ntu.edu.sg" -> "*.ntu.edu.sg": the scheme only when it is not https. */
export const siteLabel = (origin: string) => origin.replace(/^https:\/\//, '')

/** "someone42@mail.example.edu.sg" -> "s***42@m***.e***.edu.sg": enough to tell accounts apart at a glance. */
export function maskAccount(account: string): string {
  if (!account) return ''
  const part = (text: string) => (text.length > 4 ? `${text[0]}***${text.slice(-2)}` : `${text[0] ?? ''}***`)
  const at = account.lastIndexOf('@')
  if (at < 0) return part(account)
  const labels = account.slice(at + 1).split('.')
  const keep = labels.length > 2 ? 2 : labels.length
  const domain = [...labels.slice(0, labels.length - keep).map(l => `${l[0] ?? ''}***`), ...labels.slice(labels.length - keep)].join('.')
  return `${part(account.slice(0, at))}@${domain}`
}

/**
 * Sites as typed (one per line, or separated by spaces / commas) -> origins for the server:
 * "ntu.edu.sg" -> "https://ntu.edu.sg"; a pasted URL keeps only its origin. The server checks them.
 */
export function parseSites(text: string): string[] {
  const sites = text
    .split(/[\s,，、]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => {
      const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`
      const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]+)/i.exec(withScheme)
      return m ? `${m[1]!.toLowerCase()}${m[2]!.toLowerCase()}` : withScheme
    })
  return [...new Set(sites)]
}

export interface LoginDraft {
  sites: string
  username: string
  password: string
  totpSeed: string
}

/** 网站 / 账号 / 密码 (and, on request, the two-step key) as one grouped block. */
export function LoginFields({
  draft,
  onChange,
  passwordPlaceholder = '密码',
  focus = 'username',
}: {
  draft: LoginDraft
  onChange: (patch: Partial<LoginDraft>) => void
  passwordPlaceholder?: string
  focus?: 'sites' | 'username'
}) {
  const [reveal, setReveal] = useState(false)
  const [withTotp, setWithTotp] = useState(draft.totpSeed !== '')
  return (
    <>
      <div className="login-fields">
        <label className="login-field">
          <span>网站</span>
          <textarea
            rows={Math.max(1, draft.sites.split('\n').length)}
            value={draft.sites}
            spellCheck={false}
            autoFocus={focus === 'sites'}
            placeholder="ntu.edu.sg"
            onChange={e => onChange({ sites: e.target.value })}
          />
        </label>
        <label className="login-field">
          <span>账号</span>
          <input value={draft.username} spellCheck={false} autoComplete="off" autoFocus={focus === 'username'} placeholder="账号" onChange={e => onChange({ username: e.target.value })} />
        </label>
        <label className="login-field">
          <span>密码</span>
          <span className="with-action">
            <input type={reveal ? 'text' : 'password'} value={draft.password} autoComplete="new-password" placeholder={passwordPlaceholder} onChange={e => onChange({ password: e.target.value })} />
            <button type="button" className="icon reveal" aria-label={reveal ? '隐藏密码' : '显示密码'} title={reveal ? '隐藏密码' : '显示密码'} onClick={() => setReveal(!reveal)}>
              <EyeIcon off={!reveal} />
            </button>
          </span>
        </label>
        {withTotp && (
          <label className="login-field">
            <span>两步验证密钥</span>
            <input value={draft.totpSeed} spellCheck={false} autoComplete="off" placeholder="身份验证器里的 base32 密钥" onChange={e => onChange({ totpSeed: e.target.value })} />
          </label>
        )}
      </div>
      {!withTotp && (
        <button type="button" className="link add-totp" onClick={() => setWithTotp(true)}>
          + 两步验证密钥
        </button>
      )}
    </>
  )
}

/** What a credential card opens: the user types the login the agent asked for. */
export function CredentialDialog({ card, onClose }: { card: CredentialCard; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const host = new URL(card.origin).host
  const [draft, setDraft] = useState<LoginDraft>({ sites: siteLabel(card.origin), username: '', password: '', totpSeed: '' })
  const [save, setSave] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const dialog = ref.current!
    if (!dialog.open) dialog.showModal()
  }, [])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const origins = parseSites(draft.sites)
    if (origins.length === 0) return setError('请填写网站')
    if (!draft.password) return setError('请填写密码')
    setError('')
    setBusy(true)
    try {
      await api.answerCredential(card.id, {
        origins,
        ...(card.name ? { name: card.name } : {}),
        username: draft.username,
        password: draft.password,
        ...(draft.totpSeed.trim() ? { totpSeed: draft.totpSeed.trim() } : {}),
        save,
      })
      onClose()
    } catch (e) {
      setError(cleanError(e))
      setBusy(false)
    }
  }

  return (
    <dialog ref={ref} className="credential-dialog" aria-labelledby={`${card.id}-title`} onClose={onClose}>
      <form autoComplete="off" onSubmit={submit}>
        <button type="button" className="icon close" aria-label="关闭" title="关闭" onClick={onClose}>
          <CloseIcon />
        </button>
        <div className="vault-tile large">
          <VaultIcon size={26} />
        </div>
        <h3 id={`${card.id}-title`}>{card.name ?? '登录信息'}</h3>
        <p className="credential-lead">agent 想登录 {host}</p>
        {card.reason && <p className="credential-reason">{card.reason}</p>}
        <LoginFields draft={draft} onChange={patch => setDraft({ ...draft, ...patch })} />
        <label className="save-check">
          <input type="checkbox" checked={save} onChange={e => setSave(e.target.checked)} />
          保存到密钥，下次直接用
        </label>
        <p className="credential-note">{save ? '' : '不保存的话，agent 只能在这次任务里用，最多一小时。'}经端到端加密直接交给 agent 的浏览器，模型和中继都看不到。</p>
        {error && <div className="setup-error">{error}</div>}
        <div className="dialog-actions">
          <button type="button" className="ghost" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? '提交中…' : '填入'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
