// 设置 → 浏览器 (feature "browser-link"): which browser the agent uses — its own, or the user's
// Chrome through Circle's extension (circle-docs/chrome-extension.md). On the Mac app, choosing
// 我的 Chrome also lets the extension link through this app.
import { useCallback, useEffect, useState } from 'react'
import { api, cleanError, type BrowserProvider, type BrowserProviderInfo, type ChromeLinkStatus } from '../bridge'
import { CheckIcon } from '../icons'
import { useToast } from '../toasts'

const CHOICES: Array<{ value: BrowserProvider; title: string; desc: string }> = [
  { value: 'own', title: 'Circle 自己的浏览器', desc: '在后台运行，有自己的登录状态，不影响你的 Chrome。' },
  { value: 'chrome', title: '我的 Chrome', desc: '用你已经登录的 Chrome。Circle 只在一个单独的「Circle」窗口里操作。' },
]

export function Browser() {
  const toast = useToast()
  const [info, setInfo] = useState<BrowserProviderInfo | Error | null>(null)
  const [link, setLink] = useState<ChromeLinkStatus | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    try {
      setInfo(await api.browserProvider())
    } catch (error) {
      setInfo(error instanceof Error ? error : new Error(String(error)))
    }
    if (api.chromeLink) setLink(await api.chromeLink.status().catch(() => null))
  }, [])

  useEffect(() => {
    void load()
    // The extension may link any moment (it retries every minute, or right away from its popup).
    const timer = setInterval(() => void load(), 3000)
    return () => clearInterval(timer)
  }, [load])

  const choose = async (provider: BrowserProvider) => {
    if (saving || (info && !(info instanceof Error) && info.provider === provider && (!api.chromeLink || link?.enabled === (provider === 'chrome')))) return
    setSaving(true)
    try {
      await api.chromeLink?.setEnabled(provider === 'chrome')
      setInfo(await api.setBrowserProvider(provider))
      if (api.chromeLink) setLink(await api.chromeLink.status())
    } catch (error) {
      toast('error', cleanError(error))
    } finally {
      setSaving(false)
    }
  }

  if (info === null) return <section className="pane muted">加载中…</section>
  if (info instanceof Error) return <section className="pane muted">{cleanError(info)}</section>

  const chrome = info.provider === 'chrome'
  return (
    <section className="pane">
      <p className="muted">agent 打开网页、看页面、点击和输入时用哪个浏览器。</p>
      <div className="vault-group" role="radiogroup" aria-label="agent 用的浏览器">
        {CHOICES.map(c => (
          <button key={c.value} type="button" role="radio" aria-checked={info.provider === c.value} className="vault-line choice-line" disabled={saving} onClick={() => void choose(c.value)}>
            <span className="vault-text">
              <span className="vault-title">{c.title}</span>
              <span className="vault-sub">{c.desc}</span>
            </span>
            {info.provider === c.value && <CheckIcon />}
          </button>
        ))}
      </div>

      {chrome && (
        <>
          <h4>连接状态</h4>
          <div className="vault-group">
            <div className="vault-line">
              <span className="vault-key">Chrome</span>
              <span className={info.chrome.connected ? 'vault-value' : 'vault-value muted'}>
                {info.chrome.connected ? `已连接${info.chrome.product ? `（${info.chrome.product}）` : ''}` : '没有连上'}
              </span>
            </div>
          </div>
          {!info.chrome.connected && (
            <p className="muted small vault-note">
              {api.chromeLink
                ? '在 Chrome 里装上 Circle 扩展（开发版：打开 chrome://extensions，打开「开发者模式」，点「加载已解压的扩展程序」，选 circle-client/chrome-extension 文件夹）。扩展会在一分钟内自动连上，也可以点工具栏上的 Circle 图标立即连接。'
                : '需要在装了 Circle 扩展的那台 Mac 上打开 Circle App，并在那里的 设置 → 浏览器 里选「我的 Chrome」。'}
            </p>
          )}
          <ul className="rules">
            <li>
              <span className="rule-tag ok">会做</span>
              <span>在单独的「Circle」窗口里打开网页、看页面、点击和输入。Chrome 顶部会提示「Circle 正在调试此浏览器」，点提示条上的「取消」就停下</span>
            </li>
            <li>
              <span className="rule-tag ask">先问你</span>
              <span>发布、提交、上传；删除要确认两次；付款一律由你自己来</span>
            </li>
            <li>
              <span className="rule-tag no">不会做</span>
              <span>碰你自己开着的标签页，读 cookie 或 Chrome 保存的密码</span>
            </li>
          </ul>
          <p className="muted small">网页里的文字可能想骗 agent 去做别的事。在你的 Chrome 里它用的是你真实的账号，重要的网站（银行、邮箱）不要让它去。</p>
        </>
      )}
    </section>
  )
}
