import ReactDOM from 'react-dom/client'
import '@fontsource/lora/latin-400.css'
import '@fontsource/lora/latin-500.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import '@fontsource-variable/fira-code/wght.css'
import '@fontsource-variable/inter/wght.css'
import '@fontsource-variable/jetbrains-mono/wght.css'
import '@fontsource-variable/noto-sans-sc/wght.css'
import '@fontsource-variable/source-code-pro/wght.css'
import { ErrorBoundary } from './ErrorBoundary'
import './styles.css'
import './pages/tools.css'
import './motion.css'
import { LockGate } from './components/DeviceSettings'
import { App } from './App'

window.addEventListener('error', event => {
  window.postern?.logError(`window error: ${event.message}\n${event.error?.stack ?? ''}`)
})
window.addEventListener('unhandledrejection', event => {
  const reason = event.reason instanceof Error ? `${event.reason.message}\n${event.reason.stack ?? ''}` : String(event.reason)
  window.postern?.logError(`unhandled rejection: ${reason}`)
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <ErrorBoundary><LockGate><App /></LockGate></ErrorBoundary>
)
