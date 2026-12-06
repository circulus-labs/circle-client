import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { installBridge } from './bridge'
import { App } from './App'
import { fitToKeyboard } from './keyboard'
import { ToastProvider } from './toasts'
import '../styles/style.css'
import '../styles/app.css'

// `vite --mode web` builds the web app (web-shell.ts); otherwise this is the Tauri app (shell.ts).
const { createShell } = import.meta.env.MODE === 'web' ? await import('./web-shell') : await import('./shell')
const bridge = await createShell()
installBridge(bridge)
document.body.dataset.platform = bridge.platform
if (bridge.platform === 'ios') fitToKeyboard()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
)
