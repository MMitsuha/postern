import { useEffect, useState, type FormEvent } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import type { SyncStatus } from '../../shared/api'
import { syncPasswordLimit, syncRegistrationPasswordMin, syncUsernameLimit } from '../../shared/sync-auth'
import type { SyncServerInfo } from '../../shared/sync-protocol'
import type { Workspace } from '../../shared/schema'
import { api, errorMessage } from '../api'
import { Button, Field } from '../components/ui'

const conflictLabels: Record<string, string> = {
  hosts: '主机', snippets: '命令片段', identities: '身份与凭据', cloud: 'WebDAV 配置',
  knownHosts: '主机信任记录（下次连接需核对指纹）', settings: '偏好设置',
  'settings.fontSize': '终端字号', 'settings.terminalTheme': '终端主题',
  'settings.cursorStyle': '光标样式', 'settings.keepaliveInterval': '心跳间隔', 'settings.confirmClose': '关闭连接确认'
}

function syncMessage(conflicts: string[]) {
  const groups = conflicts.map(path => conflictLabels[path] || conflictLabels[path.split('.')[0]] || '配置')
  return groups.length ? `已处理 ${groups.length} 项冲突：${[...new Set(groups)].join('、')}。` : '本机与服务器的配置已同步。'
}

export function SyncSettings({ update, unsaved, onSyncBusy }: {
  update: (w: Workspace) => void
  unsaved: boolean
  onSyncBusy: (busy: boolean) => void
}) {
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const [endpoint, setEndpoint] = useState(''), [username, setUsername] = useState(''), [password, setPassword] = useState('')
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login')
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('')
  const [checked, setChecked] = useState<{ endpoint: string; info: SyncServerInfo } | null>(null)
  const info = checked?.endpoint === endpoint.trim() ? checked.info : undefined
  const hasConsole = info?.protocol === 2 || (status?.protocol === 2 && status.endpoint === endpoint.trim())
  const registrationClosed = info?.protocol === 2 && !info.registrationOpen
  const registering = authMode === 'register'
  const usesHttp = URL.canParse(endpoint) && new URL(endpoint).protocol === 'http:'

  function showAccount(next: SyncStatus) {
    setStatus(next)
    setEndpoint(next.endpoint)
    setUsername(next.username)
  }

  useEffect(() => {
    let active = true
    let receivedEvent = false
    const unsubscribe = api.onSyncEvent(event => {
      receivedEvent = true
      showAccount(event.status)
      if (event.type === 'switched') {
        setError('')
        setMessage('')
      } else if (event.type === 'synced') {
        setError('')
        setMessage(syncMessage(event.conflicts))
      } else {
        setMessage('')
        setError(event.status.loggedIn ? `${event.error} 将自动重试。` : event.error)
      }
    })
    void api.syncStatus().then(next => { if (active && !receivedEvent) showAccount(next) }).catch(e => { if (active) setError(errorMessage(e)) })
    return () => { active = false; unsubscribe() }
  }, [])

  async function perform(operation: 'login' | 'register' | 'run' | 'logout') {
    setBusy(true)
    if (operation === 'run') onSyncBusy(true)
    setError('')
    setMessage('')
    try {
      if (operation === 'login' || operation === 'register') {
        const credentials = { endpoint: endpoint.trim(), username: username.trim(), password }
        showAccount(operation === 'register' ? await api.syncRegister(credentials) : await api.syncLogin(credentials))
        setPassword('')
        setAuthMode('login')
        if (operation === 'register') setMessage('账号已创建并登录。')
      } else if (operation === 'logout') {
        showAccount(await api.syncLogout())
      } else {
        const result = await api.syncRun()
        update(result.workspace)
        showAccount(result.status)
        setMessage(syncMessage(result.conflicts))
      }
    } catch (e) {
      setError(errorMessage(e))
      if (operation === 'run' || operation === 'logout') await api.syncStatus().then(showAccount).catch(() => {})
    } finally {
      setBusy(false)
      if (operation === 'run') onSyncBusy(false)
    }
  }

  async function inspect() {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const address = endpoint.trim()
      const info = await api.syncInspect(address)
      setChecked({ endpoint: address, info })
      if (info.protocol === 2 && !info.registrationOpen && registering) {
        setAuthMode('login')
        setPassword('')
      }
    } catch (e) { setChecked(null); setError(errorMessage(e)) }
    finally { setBusy(false) }
  }

  const consoleButton = hasConsole && <Button type="button" disabled={busy} onClick={() => {
    void api.openExternal(endpoint.trim().replace(/\/+$/, '') + '/').catch(e => setError(errorMessage(e)))
  }}><ExternalLink size={14} />打开 Web 控制台</Button>

  function submitAccount(event: FormEvent) {
    event.preventDefault()
    void perform(authMode)
  }

  function switchAuthMode() {
    setAuthMode(registering ? 'login' : 'register')
    setPassword('')
    setError('')
    setMessage('')
  }

  return <section className="settings-section" aria-labelledby="sync-heading">
    <div className="settings-label"><RefreshCw size={19} /><h3 id="sync-heading">配置同步</h3></div>
    <div className="settings-content sync-settings">
      <p>登录后，主机、身份、已保存的私钥与密码、信任指纹、命令片段、偏好和 WebDAV 配置会自动同步。保存更改后，同账号的在线设备会立即更新。服务器会解密并合并这些数据，请使用你信任的服务器。</p>
      {usesHttp && <p className="form-error" role="alert"><strong>HTTP 明文传输。</strong>网络中的其他人可能读取你的账号密码、登录令牌和 SSH 私钥，也可能篡改同步数据。建议使用 HTTPS。</p>}
      {status?.loggedIn ? <>
        <div className="sync-account"><strong>{status.username}</strong><span>{status.endpoint}</span>{status.deviceName && <span>本机设备 · {status.deviceName}</span>}</div>
        <p>{status.lastSynced ? `上次同步 ${new Date(status.lastSynced).toLocaleString('zh-CN')} · 版本 ${status.revision}` : '正在进行首次同步…'}</p>
        <div className="sync-actions">
          <Button variant="primary" disabled={busy || unsaved} onClick={() => void perform('run')}>立即同步</Button>
          {consoleButton}
          <Button disabled={busy} onClick={() => void perform('logout')}>退出同步账号</Button>
        </div>
        {unsaved && <p>请先保存上方已修改的偏好设置。</p>}
      </> : status && <form onSubmit={submitAccount}>
        <Field label="同步服务器地址"><input type="url" placeholder="https://sync.example.com" required maxLength={2000} value={endpoint} disabled={busy} onChange={e => { setEndpoint(e.target.value); setChecked(null); setMessage(''); setError('') }} /></Field>
        <div className="sync-actions"><Button type="button" disabled={busy || !endpoint.trim()} onClick={() => void inspect()}>检查服务器</Button>{consoleButton}</div>
        {info && <p role="status">{info.protocol === 1 ? '未检测到 Web 控制台。如果这是旧版同步服务，仍可尝试登录。' : registrationClosed ? '已连接，公开注册已关闭。请使用已有账号登录。' : '已连接，服务器允许注册新账号。'}</p>}
        <div className="form-grid">
          <Field label="用户名"><input required maxLength={syncUsernameLimit} autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} /></Field>
          <Field label="账号密码" hint={registering ? `注册密码至少需要 ${syncRegistrationPasswordMin} 个字符。` : undefined}>
            <input required type="password" minLength={registering ? syncRegistrationPasswordMin : undefined} maxLength={syncPasswordLimit} autoComplete={registering ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} />
          </Field>
        </div>
        <div className="sync-actions">
          <Button type="submit" busy={busy}>{registering ? '注册并登录' : '登录同步服务器'}</Button>
          <Button type="button" variant="ghost" disabled={busy || registrationClosed} onClick={switchAuthMode}>{registering ? '返回登录' : '注册新账号'}</Button>
        </div>
      </form>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </div>
  </section>
}
