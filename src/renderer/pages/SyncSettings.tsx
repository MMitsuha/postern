import { useEffect, useState, type FormEvent } from 'react'
import { RefreshCw } from 'lucide-react'
import type { SyncStatus } from '../../shared/api'
import type { Workspace } from '../../shared/schema'
import { api, errorMessage } from '../api'
import { Button, Field } from '../components/ui'

const conflictLabels: Record<string, string> = {
  hosts: '主机', snippets: '命令片段', identities: '身份与凭据', cloud: 'WebDAV 配置',
  knownHosts: '主机信任记录（下次连接需核对指纹）', settings: '偏好设置',
  'settings.fontSize': '终端字号', 'settings.terminalTheme': '终端主题',
  'settings.cursorStyle': '光标样式', 'settings.keepaliveInterval': '心跳间隔', 'settings.confirmClose': '关闭连接确认'
}

export function SyncSettings({ update, unsaved, onSyncBusy }: {
  update: (w: Workspace) => void
  unsaved: boolean
  onSyncBusy: (busy: boolean) => void
}) {
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const [endpoint, setEndpoint] = useState(''), [username, setUsername] = useState(''), [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('')

  function showAccount(next: SyncStatus) {
    setStatus(next)
    setEndpoint(next.endpoint)
    setUsername(next.username)
  }

  useEffect(() => {
    let active = true
    void api.syncStatus().then(next => { if (active) showAccount(next) }).catch(e => { if (active) setError(errorMessage(e)) })
    return () => { active = false }
  }, [])

  async function perform(operation: 'login' | 'run' | 'logout') {
    setBusy(true)
    if (operation === 'run') onSyncBusy(true)
    setError('')
    setMessage('')
    try {
      if (operation === 'login') {
        showAccount(await api.syncLogin({ endpoint: endpoint.trim(), username: username.trim(), password }))
        setPassword('')
      } else if (operation === 'logout') {
        showAccount(await api.syncLogout())
      } else {
        const result = await api.syncRun()
        update(result.workspace)
        showAccount(result.status)
        const groups = result.conflicts.map(path => conflictLabels[path] || conflictLabels[path.split('.')[0]] || '配置')
        setMessage(groups.length ? `已处理 ${groups.length} 项冲突：${[...new Set(groups)].join('、')}。` : '本机与服务器的配置已同步。')
      }
    } catch (e) {
      setError(errorMessage(e))
      if (operation !== 'login') await api.syncStatus().then(showAccount).catch(() => {})
    } finally {
      setBusy(false)
      if (operation === 'run') onSyncBusy(false)
    }
  }

  function login(event: FormEvent) {
    event.preventDefault()
    void perform('login')
  }

  return <section className="settings-section" aria-labelledby="sync-heading">
    <div className="settings-label"><RefreshCw size={19} /><h3 id="sync-heading">配置同步</h3></div>
    <div className="settings-content sync-settings">
      <p>同步主机、身份、已保存的私钥与密码、信任指纹、命令片段、偏好和 WebDAV 配置。服务器会解密并合并这些数据，请使用你信任的服务器。</p>
      {status?.loggedIn ? <>
        <div className="sync-account"><strong>{status.username}</strong><span>{status.endpoint}</span></div>
        <p>{status.lastSynced ? `上次同步 ${new Date(status.lastSynced).toLocaleString('zh-CN')} · 版本 ${status.revision}` : '此设备尚未与该账号同步。'}</p>
        <div className="sync-actions">
          <Button variant="primary" disabled={busy || unsaved} onClick={() => void perform('run')}>立即同步</Button>
          <Button disabled={busy} onClick={() => void perform('logout')}>退出同步账号</Button>
        </div>
        {unsaved && <p>请先保存上方已修改的偏好设置。</p>}
      </> : status && <form onSubmit={login}>
        <Field label="同步服务器地址"><input type="url" placeholder="https://sync.example.com" required maxLength={2000} value={endpoint} onChange={e => setEndpoint(e.target.value)} /></Field>
        <div className="form-grid">
          <Field label="用户名"><input required autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} /></Field>
          <Field label="账号密码"><input required type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>
        </div>
        <Button type="submit" busy={busy}>登录同步服务器</Button>
      </form>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </div>
  </section>
}
