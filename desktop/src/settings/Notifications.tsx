// 设置 → 通知 (the web app): Web Push for due reminders and mail alerts, so they arrive as system
// notifications with no Circle page open (web-push.ts). The browser asks for permission only when
// the person presses 开启通知 here.
import { useEffect, useState } from 'react'
import { api, cleanError, type PushState } from '../bridge'
import { useToast } from '../toasts'

const UNSUPPORTED: Record<Extract<PushState, { kind: 'unsupported' }>['reason'], string> = {
  insecure: '这个地址不是 https，浏览器不允许网页推送通知。请用 https 地址打开 Circle。',
  'ios-home-screen':
    'iPhone 和 iPad 上，只有添加到主屏幕的网页 app 才能收到通知（需要 iOS 16.4 或更新）：在 Safari 里点「分享」→「添加到主屏幕」，然后从主屏幕打开 Circle。主屏幕上的 Circle 和 Safari 里的数据不互通，需要在那里重新配对一次，再回到这里开启通知。',
  browser: '这个浏览器不支持网页推送通知。可以换用新版 Chrome、Edge、Firefox 或 Safari。',
  server: '你的 agent 还不支持推送通知。更新 agent 后再来开启。',
}

const STATUS: Record<PushState['kind'], string> = {
  on: '已开启',
  off: '未开启',
  denied: '被浏览器阻止',
  unsupported: '不可用',
}

export function Notifications() {
  const toast = useToast()
  const push = api.push!
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    push.state().then(
      s => live && setState(s),
      e => {
        if (!live) return
        setState({ kind: 'off' })
        toast('error', cleanError(e))
      },
    )
    return () => {
      live = false
    }
  }, [push, toast])

  const act = async (work: () => Promise<PushState | void>, done?: string) => {
    setBusy(true)
    try {
      const next = await work()
      if (next) setState(next)
      if (done && (!next || next.kind === 'on')) toast('info', done)
    } catch (error) {
      toast('error', cleanError(error))
    } finally {
      setBusy(false)
    }
  }

  if (state === null) return <section className="pane muted">加载中…</section>

  return (
    <section className="pane">
      <p className="muted">开启后，到时间的目标和值得一看的邮件会以系统通知出现，即使没有打开 Circle 的网页。</p>
      <div className="group">
        <div className="row-item">
          <span className="label">这个浏览器</span>
          <span className="value">{STATUS[state.kind]}</span>
        </div>
        {(state.kind === 'off' || state.kind === 'on') && (
          <div className="row-item">
            <span className="label">推送通知</span>
            <span className="row-actions">
              {state.kind === 'off' ? (
                // From the click itself: the browser asks for permission only after a user gesture.
                <button type="button" className="primary small" disabled={busy} onClick={() => void act(() => push.enable(), '通知已开启')}>
                  开启通知
                </button>
              ) : (
                <>
                  <button type="button" className="ghost small" disabled={busy} onClick={() => void act(() => push.test(), '已发送，几秒内会收到')}>
                    发送测试通知
                  </button>
                  <button type="button" className="ghost danger small" disabled={busy} onClick={() => void act(() => push.disable())}>
                    关闭
                  </button>
                </>
              )}
            </span>
          </div>
        )}
      </div>
      {state.kind === 'unsupported' && <p className="muted small">{UNSUPPORTED[state.reason]}</p>}
      {state.kind === 'denied' && <p className="muted small">浏览器阻止了 Circle 的通知。请在浏览器的网站设置里允许这个网站发送通知，然后回到这里开启。</p>}
      {state.kind === 'off' && <p className="muted small">点「开启通知」后，浏览器会问你是否允许。只对这台设备上的这个浏览器生效，其他设备分别开启。</p>}
      <p className="muted small">
        通知经由浏览器厂商的推送服务（Google、Mozilla 或 Apple）送达。内容在 agent 那里加密，只有这个浏览器能解开；通知里只有标题和一句话，不含邮件正文。
      </p>
    </section>
  )
}
