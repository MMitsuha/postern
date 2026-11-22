import ReactDOM from 'react-dom/client'
import '@fontsource/cormorant-garamond/latin-400.css'
import '@fontsource/cormorant-garamond/latin-400-italic.css'
import '@fontsource/cormorant-garamond/latin-600.css'
import '@fontsource/lora/latin-400.css'
import '@fontsource/lora/latin-500.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import { App } from './App'
import { ErrorBoundary } from './ErrorBoundary'
import './styles.css'
import './motion.css'

window.addEventListener('error', event => {
  window.postern?.logError(`window error: ${event.message}\n${event.error?.stack ?? ''}`)
})
window.addEventListener('unhandledrejection', event => {
  const reason = event.reason instanceof Error ? `${event.reason.message}\n${event.reason.stack ?? ''}` : String(event.reason)
  window.postern?.logError(`unhandled rejection: ${reason}`)
})

ReactDOM.createRoot(document.getElementById('root')!).render(<ErrorBoundary><App /></ErrorBoundary>)
