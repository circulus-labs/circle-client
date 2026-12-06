// Circle account on circle-server (circle-docs/hosted.md §5): sign in, or register with an
// invite and a code from the email. Used on the welcome page and in Settings → 通用.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { api, cleanError, type Account, type AccountRules } from '../bridge'

type View = 'login' | 'register' | 'code'

export function AccountForms({ defaultServer, onSignedIn }: { defaultServer: string; onSignedIn?: (account: Account) => void }) {
  const [view, setView] = useState<View>('login')
  const [server, setServer] = useState(defaultServer)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [invite, setInvite] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [rules, setRules] = useState<AccountRules>({ inviteRequired: true, emailVerifyRequired: true })

  useEffect(() => {
    let live = true
    const timer = setTimeout(() => api.accountRules(server).then(r => live && setRules(r), () => {}), 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [server])

  const run = async (work: () => Promise<void>) => {
    setError('')
    setBusy(true)
    try {
      await work()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }
  const show = (next: View) => {
    setError('')
    setView(next)
  }
  const signedIn = (account: Account) => {
    // Nothing secret stays in the form once it has done its job.
    setPassword('')
    setRepeat('')
    setCode('')
    onSignedIn?.(account)
  }

  const login = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => signedIn(await api.accountLogin(server, email, password)))
  }
  const register = (event: FormEvent) => {
    event.preventDefault()
    if (password !== repeat) return setError('两次输入的密码不一样。')
    void run(async () => {
      const account = await api.accountRegister(server, email, password, invite)
      if (account) return signedIn(account)
      setNotice(`如果 ${email.trim()} 可以注册，验证码已经发过去了，15 分钟内有效。`)
      setCode('')
      setView('code')
    })
  }
  const resend = () =>
    void run(async () => {
      await api.accountRegister(server, email, password, invite)
      setNotice('新的验证码发出去了，之前那个已经作废。')
    })
  const verify = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => signedIn(await api.accountVerify(code)))
  }

  const serverField = (
    <label>
      账号服务器
      <input name="server" required spellCheck={false} placeholder="https://circle.example.com" value={server} onChange={e => setServer(e.target.value)} />
      <span className="field-hint">一般不用改；自己部署的填自己的地址。</span>
    </label>
  )
  const failure = error && <div className="setup-error">{error}</div>

  if (view === 'code')
    return (
      <form className="setup" autoComplete="off" onSubmit={verify}>
        <div className="account-notice">{notice}</div>
        <label>
          验证码
          <input
            name="code"
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            placeholder="6 位数字"
            className="code-input"
            value={code}
            onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
            autoFocus
          />
          <span className="field-hint">没收到？看看垃圾邮件，或者重新获取。最多可以试 5 次。</span>
        </label>
        {failure}
        <button type="submit" className="primary wide" disabled={busy || code.length !== 6}>
          {busy ? '验证中…' : '完成注册'}
        </button>
        <div className="account-links">
          <button type="button" className="link" disabled={busy} onClick={resend}>
            重新获取验证码
          </button>
          <button type="button" className="link" disabled={busy} onClick={() => show('register')}>
            返回修改
          </button>
        </div>
      </form>
    )

  return (
    <div className="account-forms">
      <div className="segmented" role="tablist" aria-label="登录或注册">
        <SegmentButton selected={view === 'login'} onClick={() => show('login')}>
          登录
        </SegmentButton>
        <SegmentButton selected={view === 'register'} onClick={() => show('register')}>
          注册
        </SegmentButton>
      </div>

      {view === 'login' ? (
        <form className="setup" onSubmit={login}>
          {serverField}
          <label>
            邮箱
            <input name="email" type="email" required autoComplete="username" spellCheck={false} value={email} onChange={e => setEmail(e.target.value)} />
          </label>
          <label>
            密码
            <input name="password" type="password" required autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
          </label>
          {failure}
          <button type="submit" className="primary wide" disabled={busy}>
            {busy ? '登录中…' : '登录'}
          </button>
          <div className="account-links">
            <span className="muted small">还没有账号？</span>
            <button type="button" className="link" onClick={() => show('register')}>
              注册一个
            </button>
          </div>
        </form>
      ) : (
        <form className="setup" onSubmit={register}>
          {serverField}
          <label>
            邮箱
            <input name="email" type="email" required autoComplete="username" spellCheck={false} value={email} onChange={e => setEmail(e.target.value)} />
            {rules.emailVerifyRequired && <span className="field-hint">验证码会发到这个邮箱。</span>}
          </label>
          <label>
            密码
            <input name="password" type="password" required minLength={10} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} />
            <span className={`field-hint${password && password.length < 10 ? ' warn' : ''}`}>至少 10 位，不要用常见密码，也不要包含邮箱。</span>
          </label>
          <label>
            再输一次密码
            <input name="repeat" type="password" required autoComplete="new-password" value={repeat} onChange={e => setRepeat(e.target.value)} />
            {repeat && repeat !== password && <span className="field-hint bad">两次输入的不一样。</span>}
          </label>
          {rules.inviteRequired && <label>
            邀请码
            <input name="invite" required spellCheck={false} autoComplete="off" placeholder="XXXX-XXXX-XXXX" value={invite} onChange={e => setInvite(e.target.value)} />
            <span className="field-hint">试运行期间注册需要邀请码，向 Circle 团队要。</span>
          </label>}
          {failure}
          <button type="submit" className="primary wide" disabled={busy}>
            {busy ? '请稍候…' : rules.emailVerifyRequired ? '获取验证码' : '注册'}
          </button>
        </form>
      )}
    </div>
  )
}

function SegmentButton({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={selected} className={selected ? 'selected' : undefined} onClick={onClick}>
      {children}
    </button>
  )
}

/** Who is signed in, and signing out. */
export function AccountCard({ account, children }: { account: Account; children?: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const logout = async () => {
    setBusy(true)
    setError('')
    try {
      await api.accountLogout()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="setup account-card">
      <div className="account-who">
        <span className="account-avatar" aria-hidden="true">
          {account.user.email.slice(0, 1).toUpperCase()}
        </span>
        <div className="account-id">
          <span className="account-email">{account.user.email}</span>
          <span className="muted small">已登录 · {account.server}</span>
        </div>
        <button type="button" className="ghost small" disabled={busy} onClick={() => void logout()}>
          退出账号
        </button>
      </div>
      {children}
      {error && <div className="setup-error">{error}</div>}
    </div>
  )
}
