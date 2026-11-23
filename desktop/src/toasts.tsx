// Short messages in the corner. Anything can call useToast()(level, text).
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import type { Toast } from './bridge'

type ShowToast = (level: Toast['level'], text: string) => void
const ToastContext = createContext<ShowToast>(() => {})

export const useToast = (): ShowToast => useContext(ToastContext)

interface Live extends Toast {
  id: number
  leaving: boolean
}

let nextId = 1

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Live[]>([])
  const show = useCallback<ShowToast>((level, text) => {
    const id = nextId++
    setToasts(list => [...list, { id, level, text, leaving: false }])
    setTimeout(() => setToasts(list => list.map(t => (t.id === id ? { ...t, leaving: true } : t))), 5000)
    setTimeout(() => setToasts(list => list.filter(t => t.id !== id)), 5600)
  }, [])
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toasts">
        {toasts.map(t => (
          <div key={t.id} className={`toast ${t.level}${t.leaving ? ' leaving' : ''}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}
