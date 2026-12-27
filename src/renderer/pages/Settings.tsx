import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { uiFonts } from '../../shared/ui-fonts'
import { bindings } from '../../shared/desktop'
import { resolveTerminalTheme, terminalPresetMeta, terminalPresets } from '../../shared/terminal-theme'
import './appearance.css'
import { DesktopTools } from '../components/WorkspaceTools'
import { DeviceSettings } from '../components/DeviceSettings'
import { SyncSettings } from './SyncSettings'
import { terminalFonts } from '../../shared/terminal-fonts'
import {
  Check, Download, FileKey, FolderCog, FolderOpen, Import, Keyboard, Monitor, Moon, Palette, RefreshCw, ScrollText,
  ShieldCheck, SlidersHorizontal, SquareTerminal, Sun, Trash2, Waypoints
} from 'lucide-react'
import type { Settings, Workspace } from '../../shared/schema'
import type { KnownHost, UpdateStatus } from '../../shared/api'
import type { UpdateInfo } from '../../shared/update'
import type { Notify } from '../types'
import { api, errorMessage, isDesktop } from '../api'
import { Button, Field, PageHeader, Presence, Modal, formatBytes } from '../components/ui'

type Appearance = Settings['appearance']
type ThemeId = Settings['terminalTheme']

const appearanceModes: ReadonlyArray<{ id: Appearance; label: string; icon: ReactNode }> = [
  { id: 'system', label: '跟随系统', icon: <Monitor size={15} /> },
  { id: 'light', label: '浅色', icon: <Sun size={15} /> },
  { id: 'dark', label: '深色', icon: <Moon size={15} /> }
]

function applyAppearance(mode: Appearance) {
  const root = document.documentElement
  if (mode === 'system') delete root.dataset.theme
  else root.dataset.theme = mode
}

export const SettingsPage = memo(function SettingsPage({ workspace, update, notify, secureStorage, version, platform, active, rememberTabs, onRememberTabs }: { rememberTabs?: boolean; onRememberTabs?: (enabled: boolean) => void; workspace: Workspace; update: (w: Workspace) => void; notify: Notify; secureStorage: boolean; version: string; platform: string; active: boolean }) {
  const mac = platform === 'darwin'
  const [draft, setDraft] = useState<Partial<Workspace['settings']>>({})
  const [busy, setBusy] = useState(false), [syncBusy, setSyncBusy] = useState(false)
  const settings = { ...workspace.settings, ...draft }
  function setSettings(next: Workspace['settings']) {
    setDraft(Object.fromEntries(Object.entries(next).filter(([key, value]) =>
      value !== workspace.settings[key as keyof typeof settings])))
  }
  const [knownHosts, setKnownHosts] = useState<KnownHost[]>([]), [forgetting, setForgetting] = useState<KnownHost | null>(null)
  const knownHostsRevision = useRef(0)
  const [warnings, setWarnings] = useState<string[]>([]), [showAllHosts, setShowAllHosts] = useState(false)
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null), [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null)
  const [updateCheck, setUpdateCheck] = useState<'idle' | 'checking' | 'none'>('idle'), [updateError, setUpdateError] = useState('')
  const [downloading, setDownloading] = useState(false), [downloadProgress, setDownloadProgress] = useState<{ transferred: number; total: number } | null>(null), [downloaded, setDownloaded] = useState('')
  const { foreground, background, cursor } = resolveTerminalTheme(settings)
  const customColors = settings.terminalColors ?? { foreground, background, cursor }
  const changed = JSON.stringify(settings) !== JSON.stringify(workspace.settings)
  const savedAppearance = workspace.settings.appearance
  const savedAppearanceRef = useRef(savedAppearance)
  savedAppearanceRef.current = savedAppearance
  const previewAppearance = settings.appearance
  // Preview an unsaved interface theme while this page is visible; the latest saved value is restored otherwise.
  useLayoutEffect(() => {
    if (!active || previewAppearance === savedAppearance) return
    applyAppearance(previewAppearance)
    return () => applyAppearance(savedAppearanceRef.current)
  }, [active, previewAppearance, savedAppearance])
  useEffect(() => {
    if (!isDesktop) return
    void api.updateStatus().then(setUpdateStatus).catch(() => {})
    return api.onUpdateProgress(setDownloadProgress)
  }, [])
  useEffect(() => {
    if (!isDesktop || !active) return
    const refresh = () => {
      const revision = ++knownHostsRevision.current
      void api.knownHosts().then(list => { if (revision === knownHostsRevision.current) setKnownHosts(list) }).catch(() => {})
    }
    refresh()
    window.addEventListener('postern:known-hosts-changed', refresh)
    return () => window.removeEventListener('postern:known-hosts-changed', refresh)
  }, [active])
  async function save() {
    setBusy(true)
    try { update(await api.saveSettings(settings)); setDraft({}); notify('偏好设置已保存') } catch (e) { notify(errorMessage(e), 'error') } finally { setBusy(false) }
  }
  async function importConfig() {
    try {
      const result = await api.importSshConfig()
      if (!result) return
      if (result.imported) { update(result.workspace); notify(`已导入 ${result.imported} 台主机${result.skipped ? `，跳过 ${result.skipped} 台重复主机` : ''}`) }
      else notify(result.skipped ? `已跳过 ${result.skipped} 台重复主机。` : '配置文件中没有可导入的主机。')
      if (result.warnings.length) setWarnings(result.warnings)
    } catch (e) { notify(errorMessage(e), 'error') }
  }
  async function importHosts() {
    try {
      const result = await api.importKnownHosts()
      if (!result) return
      knownHostsRevision.current++
      setKnownHosts(result.knownHosts)
      notify(`已导入 ${result.imported} 个指纹${result.skipped ? `，跳过 ${result.skipped} 项` : ''}`)
    } catch (e) { notify(errorMessage(e), 'error') }
  }
  async function forget() {
    if (!forgetting) return
    try { knownHostsRevision.current++; setKnownHosts(await api.forgetKnownHost(forgetting.host)); setForgetting(null); notify('已移除信任的服务器') }
    catch (e) { notify(errorMessage(e), 'error') }
  }
  async function checkUpdates() {
    setUpdateCheck('checking'); setUpdateError(''); setAvailableUpdate(null); setDownloaded(''); setDownloadProgress(null)
    try {
      const result = await api.checkForUpdates()
      setAvailableUpdate(result)
      setUpdateCheck(result ? 'idle' : 'none')
    } catch (error) { setUpdateError(errorMessage(error)); setUpdateCheck('idle') }
  }
  async function downloadUpdate() {
    if (!availableUpdate) return
    setDownloading(true); setDownloadProgress({ transferred: 0, total: availableUpdate.file.size }); setUpdateError('')
    try { const result = await api.downloadUpdate(); setDownloaded(result.name); notify('更新包已下载并通过 SHA-256 校验') }
    catch (error) { setUpdateError(errorMessage(error)) }
    finally { setDownloading(false); setDownloadProgress(null) }
  }
  function selectTheme(theme: ThemeId) {
    setSettings({ ...settings, terminalTheme: theme, terminalColors: theme === 'custom' ? customColors : settings.terminalColors })
  }
  const terminalStack = terminalFonts[settings.fontFamily].stack
  const themes = [...terminalPresetMeta, { id: 'custom' as const, label: '自定义' }]
  const shortcuts: Array<[string, string]> = [
    ...(isDesktop ? [] : Object.values(bindings).map(([label, a, b]): [string, string] => [label, mac ? a : b])),
    ['快捷命令片段', mac ? '⌘ + Shift + S' : 'Ctrl + Shift + S'],
    ['终端 AI', mac ? '⌘ + Shift + I' : 'Ctrl + Shift + I'],
    ['复制终端选区', mac ? '⌘ + C 或 ⌘ + Shift + C' : 'Ctrl + Shift + C'],
    ['页面后退 / 前进（焦点不在终端）', 'Alt + ← / →']
  ]
  if (isDesktop) shortcuts.push(['立即锁定应用', mac ? '⌘ + Shift + L' : 'Ctrl + Shift + L'])
  return <div className="page settings-page">
    <PageHeader title="偏好设置"
      action={<Button variant="primary" disabled={!changed || syncBusy} busy={busy} onClick={() => void save()}><Check size={15} />保存设置</Button>} />

    <section className="settings-section">
      <div className="settings-label"><Palette size={19} /><h3>界面外观</h3></div>
      <div className="settings-content">
        <div className="field">
          <span className="field-label" id="appearance-mode-label">界面主题</span>
          <div className="segmented appearance-modes" role="group" aria-labelledby="appearance-mode-label">
            {appearanceModes.map(mode => <button type="button" key={mode.id} aria-pressed={settings.appearance === mode.id}
              className={settings.appearance === mode.id ? 'active' : ''} onClick={() => setSettings({ ...settings, appearance: mode.id })}>
              {mode.icon}<span>{mode.label}</span>
            </button>)}
          </div>
          {previewAppearance !== savedAppearance && <span className="field-hint">正在预览，保存后生效。</span>}
        </div>
        <Field label="界面字体"><select style={{ fontFamily: uiFonts[settings.uiFontFamily].stack }} value={settings.uiFontFamily} onChange={e => setSettings({ ...settings, uiFontFamily: e.target.value as typeof settings.uiFontFamily })}>{Object.entries(uiFonts).map(([value, font]) => <option key={value} value={value}>{font.label}</option>)}</select></Field>
      </div>
    </section>

    <section className="settings-section">
      <div className="settings-label"><SquareTerminal size={19} /><h3>终端外观</h3></div>
      <div className="settings-content">
        <div className="theme-gallery" role="group" aria-label="终端配色">{themes.map(theme => {
          const palette = theme.id === 'custom' ? resolveTerminalTheme({ terminalTheme: 'custom', terminalColors: customColors }) : terminalPresets[theme.id]
          const selected = settings.terminalTheme === theme.id
          return <button type="button" key={theme.id} aria-label={theme.label} aria-pressed={selected}
            className={`theme-option ${theme.id} ${selected ? 'selected' : ''}`} onClick={() => selectTheme(theme.id)}>
            <div className="theme-mini" aria-label={selected ? '终端预览' : undefined} style={{ backgroundColor: palette.background, color: palette.foreground, fontFamily: terminalStack, fontSize: settings.fontSize, lineHeight: settings.lineHeight }}>
              <span><span style={{ color: palette.green }}>$</span> pwd</span><br />
              <span>/home <span className={`terminal-preview-cursor ${settings.cursorStyle}`} style={{ backgroundColor: palette.cursor }} /></span>
              <span className="theme-swatches" aria-hidden="true">
                {[palette.red, palette.green, palette.yellow, palette.blue, palette.magenta, palette.cyan].map((swatch, index) =>
                  <i key={index} style={{ backgroundColor: swatch }} />)}
              </span>
            </div>
            <div className="theme-option-label">
              <span className="theme-name">{theme.label}</span>
              {selected && <Check size={14} />}
            </div>
          </button>
        })}</div>
        {settings.terminalTheme === 'custom' && <div className="terminal-color-fields">
          {(['foreground', 'background', 'cursor'] as const).map(key => <Field key={key} label={{ foreground: '前景色', background: '背景色', cursor: '光标颜色' }[key]}>
            <input type="color" value={customColors[key]} onChange={e => setSettings({ ...settings, terminalColors: { ...customColors, [key]: e.target.value } })} />
          </Field>)}
        </div>}
        <div className="form-grid">
          <Field label="终端字体"><select value={settings.fontFamily} onChange={e => setSettings({ ...settings, fontFamily: e.target.value as typeof settings.fontFamily })}>{Object.entries(terminalFonts).map(([value, font]) => <option key={value} value={value}>{font.label}</option>)}</select></Field>
          <Field label="光标样式"><select value={settings.cursorStyle} onChange={e => setSettings({ ...settings, cursorStyle: e.target.value as typeof settings.cursorStyle })}><option value="bar">竖线</option><option value="block">方块</option><option value="underline">下划线</option></select></Field>
          <Field label={`字号 · ${settings.fontSize}px`}><input type="range" min={11} max={22} value={settings.fontSize} onChange={e => setSettings({ ...settings, fontSize: Number(e.target.value) })} /></Field>
          <Field label={`行高 · ${settings.lineHeight.toFixed(2)}`}><input type="range" min={1} max={2} step={0.05} value={settings.lineHeight} onChange={e => setSettings({ ...settings, lineHeight: Number(e.target.value) })} /></Field>
        </div>
        <Field label={`回滚缓冲区 · 每个会话 ${settings.scrollback.toLocaleString('zh-CN')} 行`}><input type="range" min={1000} max={50000} step={1000} value={settings.scrollback} onChange={e => setSettings({ ...settings, scrollback: Number(e.target.value) })} /></Field>
      </div>
    </section>

    <section className="settings-section">
      <div className="settings-label"><SlidersHorizontal size={19} /><h3>终端行为</h3></div>
      <div className="settings-content">
        <div className="setting-group">
          <label className="setting-toggle"><strong>选中即复制</strong><input type="checkbox" checked={settings.copyOnSelect} onChange={e => setSettings({ ...settings, copyOnSelect: e.target.checked })} /></label>
          <label className="setting-toggle"><span><strong>粘贴多行内容前确认</strong><small>避免从剪贴板粘贴的命令被立即执行。</small></span><input type="checkbox" checked={settings.pasteConfirm} onChange={e => setSettings({ ...settings, pasteConfirm: e.target.checked })} /></label>
          <label className="setting-toggle"><strong>终端响铃</strong><input type="checkbox" checked={settings.terminalBell} onChange={e => setSettings({ ...settings, terminalBell: e.target.checked })} /></label>
        </div>
        <Field label="终端右键"><select value={settings.rightClickAction} onChange={e => setSettings({ ...settings, rightClickAction: e.target.value as typeof settings.rightClickAction })}><option value="menu">打开操作菜单</option><option value="paste">直接粘贴剪贴板</option></select></Field>
      </div>
    </section>

    <section className="settings-section">
      <div className="settings-label"><Waypoints size={19} /><h3>连接与会话</h3></div>
      <div className="settings-content">
        <Field label="心跳间隔" hint="新连接生效。"><select value={settings.keepaliveInterval} onChange={e => setSettings({ ...settings, keepaliveInterval: Number(e.target.value) })}><option value={15}>15 秒</option><option value={30}>30 秒</option><option value={60}>60 秒</option><option value={120}>120 秒</option></select></Field>
        <div className="setting-group">
          {isDesktop && onRememberTabs && <label className="setting-toggle"><span><strong>启动时恢复会话布局</strong><small>仅在本机保留已保存主机的标签与分屏，不自动连接。</small></span><input type="checkbox" checked={rememberTabs} onChange={e => onRememberTabs(e.target.checked)} /></label>}
          <label className="setting-toggle"><span><strong>关闭连接前确认</strong><small>关闭活动会话或退出应用时提示。</small></span><input type="checkbox" checked={settings.confirmClose} onChange={e => setSettings({ ...settings, confirmClose: e.target.checked })} /></label>
        </div>
      </div>
    </section>

    {isDesktop && <section className="settings-section">
      <div className="settings-label"><ShieldCheck size={19} /><h3>安全与导入</h3></div>
      <div className="settings-content">
        <div className="settings-inline"><div><strong>信任的服务器</strong><small>首次连接时固定的 SHA-256 指纹。移除后，下次连接会重新询问。</small></div><span className="badge">{knownHosts.length} 台</span></div>
        {knownHosts.length > 0 && <>
          <ul className="known-host-list">{knownHosts.slice(0, showAllHosts ? knownHosts.length : 200).map(entry => <li key={entry.host}>
            <div><code>{entry.host}</code>{entry.fingerprints.map(fingerprint => <span key={fingerprint}>{fingerprint}</span>)}</div>
            <Button variant="ghost" onClick={() => setForgetting(entry)}><Trash2 size={14} />移除</Button>
          </li>)}</ul>
          {!showAllHosts && knownHosts.length > 200 && <Button onClick={() => setShowAllHosts(true)}>显示其余 {knownHosts.length - 200} 台服务器</Button>}
        </>}
        <div className="settings-actions">
          <Button onClick={() => void importConfig()}><Import size={15} />导入 OpenSSH 配置</Button>
          <Button onClick={() => void importHosts()}><FileKey size={15} />导入 known_hosts</Button>
          <Button onClick={() => void api.openDataFolder().catch(e => notify(errorMessage(e), 'error'))}><FolderCog size={15} />打开数据文件夹</Button>
          <Button onClick={() => void api.openLogFolder().catch(e => notify(errorMessage(e), 'error'))}><FolderOpen size={15} />打开日志文件夹</Button>
          <Button onClick={() => void api.openLicensesFolder().catch(e => notify(errorMessage(e), 'error'))}><ScrollText size={15} />第三方许可</Button>
        </div>
        <p className="field-hint">导入 OpenSSH 配置时会跳过私钥。请在“身份管理”中单独导入。</p>
        {!secureStorage && <p className="form-error" role="status">系统密钥库不可用，无法保存凭据。</p>}
      </div>
    </section>}

    {isDesktop && <DeviceSettings />}
    {isDesktop && <SyncSettings unsaved={changed || busy} onSyncBusy={setSyncBusy} update={next => {
      update(next)
      window.dispatchEvent(new Event('postern:known-hosts-changed'))
    }} />}

    <section className="settings-section">
      <div className="settings-label"><Download size={19} /><h3>软件更新</h3></div>
      <div className="settings-content">
        <div className="settings-inline"><div><strong>Postern v{version}</strong><small>{updateStatus?.configured ? updateStatus.target : isDesktop ? '此构建未配置更新通道。' : '浏览器预览不支持更新。'}</small></div>{updateStatus?.configured && <Button onClick={() => void checkUpdates()} busy={updateCheck === 'checking'}><RefreshCw size={15} />检查更新</Button>}</div>
        {updateError && <p className="form-error" role="alert">{updateError}</p>}
        {updateCheck === 'none' && <p className="export-success"><Check size={14} />当前已是最新版本。</p>}
        {availableUpdate && <div className="update-card">
          <div><strong>发现 Postern {availableUpdate.version}</strong><small>{new Date(availableUpdate.publishedAt).toLocaleString('zh-CN')} · {formatBytes(availableUpdate.file.size)}</small></div>
          {availableUpdate.notes && <pre className="update-notes">{availableUpdate.notes}</pre>}
          {downloading ? <div className="update-download"><div className="update-progress"><span style={{ width: `${downloadProgress?.total ? Math.min(100, downloadProgress.transferred / downloadProgress.total * 100) : 0}%` }} /></div><small>{downloadProgress ? `${formatBytes(downloadProgress.transferred)} / ${formatBytes(downloadProgress.total)}` : '正在下载…'}</small><Button onClick={() => void api.cancelUpdate()}>取消下载</Button></div>
            : downloaded ? <div className="update-download"><span className="export-success"><Check size={14} />已下载 {downloaded}</span><Button onClick={() => void api.revealUpdate().catch(e => notify(errorMessage(e), 'error'))}><FolderOpen size={14} />在文件夹中显示</Button></div>
              : <div className="update-download"><Button variant="primary" onClick={() => void downloadUpdate()}><Download size={14} />下载更新</Button><small>自动校验签名、文件大小和 SHA-256。下载后需手动安装。</small></div>}
        </div>}
      </div>
    </section>

    {isDesktop && <DesktopTools mac={mac} />}

    <section className="settings-section">
      <div className="settings-label"><Keyboard size={19} /><h3>{isDesktop ? '固定快捷键' : '快捷键'}</h3></div>
      <div className="settings-content shortcut-list">
        {shortcuts.map(([label, keys]) => <div key={label}><span>{label}</span><kbd>{keys}</kbd></div>)}
      </div>
    </section>
    <Presence>{forgetting && <Modal title="移除信任的服务器？" subtitle={`移除 ${forgetting.host} 的指纹后，下次连接需重新核对。`} onClose={() => setForgetting(null)}><div className="modal-actions"><Button onClick={() => setForgetting(null)}>取消</Button><Button variant="danger" onClick={() => void forget()}>移除指纹</Button></div></Modal>}</Presence>
    <Presence>{warnings.length > 0 && <Modal title="OpenSSH 导入提示" onClose={() => setWarnings([])} wide><div className="form-body"><ul className="report-list">{warnings.map((line, index) => <li key={index}>{line}</li>)}</ul><div className="modal-actions"><Button variant="primary" onClick={() => setWarnings([])}>关闭</Button></div></div></Modal>}</Presence>
  </div>
})
