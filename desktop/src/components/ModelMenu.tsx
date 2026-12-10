// The model picker next to the composer, as in dsh: the models of every provider the agent can
// talk to, grouped by provider, and the reasoning efforts the chosen model takes. A pick is saved
// to the server's settings (every device follows); the agent restarts on it once idle.
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, cleanError, type ModelInfo, type ModelsResponse, type ProviderInfo, type ReasoningEffort, type SettingsResponse } from '../bridge'
import { useToast } from '../toasts'
import { splitModelRef } from '../settings/Models'

export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  off: '关闭',
  minimal: '最少',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
}

/** Providers whose key is set (or that need none), and the current one even if not. */
function usable(catalog: ModelsResponse, settings: SettingsResponse): ProviderInfo[] {
  const current = splitModelRef(settings.model).provider
  return catalog.providers.filter(p => p.models.length > 0 && (p.id === current || !p.keyName || settings.credentials?.[p.keyName]?.configured))
}

export function ModelMenu({ onManage }: { onManage?: () => void }) {
  const toast = useToast()
  const [settings, setSettings] = useState<SettingsResponse | null>(null)
  const [catalog, setCatalog] = useState<ModelsResponse | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    try {
      const [s, m] = await Promise.all([api.settings(), api.models()])
      setSettings(s)
      setCatalog(m)
    } catch {
      // Offline or an old server: no picker until it answers.
    }
  }, [])
  useEffect(() => void load(), [load])
  useEffect(() => api.onSettings(() => void load()), [load])
  useEffect(() => {
    if (!open) return
    void load()
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [open, load])

  if (!settings) return null
  const { provider, model } = splitModelRef(settings.model)
  const info = catalog?.providers.find(p => p.id === provider)?.models.find(m => m.id === model)
  const label = `${info?.name || model}${settings.reasoning ? ` · ${EFFORT_LABELS[settings.reasoning]}` : ''}`
  const groups = catalog ? usable(catalog, settings) : []

  const pick = async (next: { model?: string; reasoning?: ReasoningEffort | null }, chosen?: ModelInfo) => {
    let reasoning = next.reasoning === undefined ? (settings.reasoning ?? null) : next.reasoning
    // A listed model takes only the efforts it lists: switching drops one it does not take.
    if (chosen && reasoning && chosen.efforts && !chosen.efforts.includes(reasoning)) reasoning = null
    if (chosen && reasoning && !chosen.efforts?.length && chosen.reasoning === false) reasoning = null
    const ref = next.model ?? settings.model
    if (ref === settings.model && (reasoning ?? undefined) === settings.reasoning) return
    setBusy(true)
    try {
      setSettings(await api.updateSettings({ revision: settings.revision, model: ref, reasoning }))
      toast('info', `已切换到 ${ref}${reasoning ? `（推理 ${EFFORT_LABELS[reasoning]}）` : ''}，agent 会在空闲时重启生效`)
    } catch (error) {
      toast('error', cleanError(error))
      await load()
    } finally {
      setBusy(false)
    }
  }

  const efforts = info?.efforts ?? []
  return (
    <div className="model-menu" ref={root}>
      <button type="button" className="model-trigger" aria-haspopup="menu" aria-expanded={open} title="选择模型和推理强度" disabled={busy} onClick={() => setOpen(!open)}>
        <span className="model-trigger-label">{label}</span>
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className="model-pop" role="menu">
          <div className="model-pop-list">
            {groups.length === 0 && <div className="model-pop-empty">{catalog?.complete === false ? 'agent 在线时才能看到模型。' : '还没有可用的提供商。'}</div>}
            {groups.map(p => (
              <div key={p.id} className="model-pop-group">
                <div className="model-pop-provider">{p.name}</div>
                {p.models.map(m => {
                  const ref = `${p.id}/${m.id}`
                  const on = ref === settings.model
                  return (
                    <button key={m.id} type="button" role="menuitemradio" aria-checked={on} className={`model-pop-item${on ? ' on' : ''}`} onClick={() => void pick({ model: ref }, m)}>
                      <span>{m.name || m.id}</span>
                      {on && <span aria-hidden>✓</span>}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
          {(efforts.length > 0 || (info === undefined && settings.reasoning)) && (
            <div className="model-pop-efforts">
              <span className="model-pop-provider">推理强度</span>
              <div className="effort-chips">
                <button type="button" className={!settings.reasoning ? 'on' : ''} onClick={() => (setOpen(false), void pick({ reasoning: null }))}>
                  默认
                </button>
                {efforts.map(level => (
                  <button key={level} type="button" className={settings.reasoning === level ? 'on' : ''} onClick={() => (setOpen(false), void pick({ reasoning: level }))}>
                    {EFFORT_LABELS[level]}
                  </button>
                ))}
              </div>
            </div>
          )}
          {onManage && (
            <button
              type="button"
              className="model-pop-manage"
              onClick={() => {
                setOpen(false)
                onManage()
              }}
            >
              管理模型提供商…
            </button>
          )}
        </div>
      )}
    </div>
  )
}
