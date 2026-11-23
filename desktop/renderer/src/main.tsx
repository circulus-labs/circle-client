import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { api } from './bridge'
import { App } from './App'
import { ToastProvider } from './toasts'
import '../styles/style.css'
import '../styles/app.css'

document.body.dataset.platform = api.platform

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
)
