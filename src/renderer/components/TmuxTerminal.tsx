import { useLayoutEffect, useRef, useState } from 'react'
import { LogOut, Send } from 'lucide-react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { Settings } from '../../shared/schema'
import { terminalInputLimit } from '../../shared/terminal-input'
import { terminalFonts } from '../../shared/terminal-fonts'
import { isLightTerminalTheme, resolveTerminalTheme } from '../../shared/terminal-theme'
import { api, errorMessage } from '../api'
import { navigationLocked } from '../terminal-navigation'
import { sessionEndpoint, type Session } from '../types'
import { Button } from './ui'
import { PasteDialog } from './OperationsDialog'

function dimensions(term: Terminal) {
  return { cols: Math.max(10, Math.min(term.cols, 500)), rows: Math.max(2, Math.min(term.rows, 300)) }
}

// This client has its own screen, input route and PTY. In particular a full-screen
// application in the underlying SSH terminal can keep rendering uninterrupted.
export function TmuxTerminal({ session, settings, name, onClose, onSend }: {
  session: Session
  settings: Settings
  name: string
  onClose: (error?: string) => void
  onSend?: (name: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const screen = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal | null>(null)
  const callbacks = useRef({ onClose, settings })
  callbacks.current = { onClose, settings }
  const [ready, setReady] = useState(false)
  const [paste, setPaste] = useState<string>()
  const sessionId = session.id

  useLayoutEffect(() => {
    const element = dialog.current!, container = screen.current!, trigger = document.activeElement
    element.showModal()
    const prefs = callbacks.current.settings
    const term = new Terminal({
      theme: resolveTerminalTheme(prefs), minimumContrastRatio: isLightTerminalTheme(prefs) ? 4.5 : 1,
      fontFamily: terminalFonts[prefs.fontFamily].stack, fontSize: prefs.fontSize, lineHeight: prefs.lineHeight,
      cursorStyle: prefs.cursorStyle, cursorBlink: true, scrollback: prefs.scrollback,
      disableStdin: true, macOptionIsMeta: true, rightClickSelectsWord: false
    })
    terminal.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(container)
    fit.fit()
    const target = { sessionId, clientId: crypto.randomUUID() }
    let live = true, ended = false, requested = false
    const finish = (error?: string) => {
      if (!live || ended) return
      ended = true
      callbacks.current.onClose(error)
    }
    const fail = (error: unknown) => finish(errorMessage(error))
    const unsubscribe = api.onTmux(event => {
      if (!live || ended || navigationLocked() || event.sessionId !== sessionId || event.clientId !== target.clientId) return
      if (event.type === 'closed') { requested = false; finish(event.error) }
      else term.write(event.data)
    })
    term.onData(data => {
      if (!live || ended || term.options.disableStdin || navigationLocked()) return
      for (let start = 0; start < data.length;) {
        let end = Math.min(start + terminalInputLimit, data.length)
        if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--
        void api.tmux({ action: 'write', ...target, data: data.slice(start, end) }).catch(fail)
        start = end
      }
    })
    const resize = () => {
      if (live && !ended && !term.options.disableStdin && !navigationLocked()) {
        void api.tmux({ action: 'resize', ...target, ...dimensions(term) }).catch(fail)
      }
    }
    term.onResize(resize)
    const observer = new ResizeObserver(() => { if (live && container.offsetWidth) fit.fit() })
    observer.observe(container)
    const confirmPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData('text')
      if (text && callbacks.current.settings.pasteConfirm && /[\r\n]/.test(text)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!navigationLocked() && !term.options.disableStdin) setPaste(text)
      }
    }
    container.addEventListener('paste', confirmPaste, true)
    queueMicrotask(() => {
      if (!live || navigationLocked()) return
      requested = true
      const size = dimensions(term)
      void api.tmux({ action: 'attach', ...target, name, ...size }).then(() => {
        if (!live || ended || navigationLocked()) return
        setReady(true)
        term.options.disableStdin = false
        if (term.cols !== size.cols || term.rows !== size.rows) resize()
        term.focus()
      }).catch(fail)
    })
    return () => {
      live = false
      unsubscribe()
      observer.disconnect()
      container.removeEventListener('paste', confirmPaste, true)
      if (requested) void api.tmux({ action: 'detach', ...target }).catch(() => {})
      term.dispose()
      terminal.current = null
      element.close()
      if (!navigationLocked() && trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [sessionId, name])

  function closePaste() {
    setPaste(undefined)
    terminal.current?.focus()
  }
  return <>
    <dialog className="modal tmux-terminal" ref={dialog} aria-label={'tmux · ' + name}
      onCancel={event => event.preventDefault()}
      onKeyDownCapture={event => {
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.code === 'KeyD') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}>
      <div className="tmux-toolbar">
        <div className="tmux-summary"><strong>tmux · {name}</strong><span>{sessionEndpoint(session)}</span></div>
        {!ready && <span role="status">正在进入…</span>}
        {onSend && <Button disabled={!ready} onClick={() => onSend(name)}><Send size={14} />发送到设备</Button>}
        <Button title="分离并返回原终端 (Ctrl+Shift+D)" aria-keyshortcuts="Control+Shift+D Meta+Shift+D"
          onClick={() => onClose()}><LogOut size={14} />分离</Button>
      </div>
      <div className="tmux-screen" style={{ backgroundColor: resolveTerminalTheme(settings).background }}>
        <div className="terminal-container" ref={screen} />
      </div>
    </dialog>
    {paste && <PasteDialog source={session} text={paste} onClose={closePaste} onConfirm={() => {
      if (!navigationLocked()) terminal.current?.paste(paste)
      closePaste()
    }} />}
  </>
}
