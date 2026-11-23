import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { installBridge } from './bridge'
import { App } from './App'
import { createShell } from './shell'
import { ToastProvider } from './toasts'
import '../styles/style.css'
import '../styles/app.css'

const bridge = await createShell()
installBridge(bridge)
document.body.dataset.platform = bridge.platform

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
)
