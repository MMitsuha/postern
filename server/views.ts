import type { Actor, AccountRow, SessionRow } from './accounts'
import { pageSize } from './accounts'
import type { AuditAction, AuditRow } from './audit'
import type { DatabaseStats } from './database'
import type { NotificationMetrics } from './notifications'
import type { HistoryRow, VaultSummary } from './store'
import { syncPasswordLimit, syncRegistrationPasswordMin, syncUsernameLimit } from '../src/shared/sync-auth'

function escape(text: string) {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
}

export const notices = {
  removed: '账号及其服务端版本历史已删除。',
  created: '账号已创建。',
  disabled: '账号已停用，所有会话已撤销。',
  enabled: '账号已启用，可以重新登录。',
  revoked: '所选会话已撤销。',
  revokedOthers: '已撤销除当前浏览器外的全部会话。',
  signedOut: '已退出登录。',
  revokedAll: '该账号的所有会话已撤销。',
  password: '密码已更新，所有设备需重新登录。',
  registration: '注册策略已保存。',
  restored: '版本已恢复，在线设备将自动接收更改。',
  pruned: '已完成过期会话与冗余记录清理。'
}

export type Notice = keyof typeof notices
export type AuditScope = 'mine' | 'all'

const tabs = {
  overview: '工作区概览',
  sessions: '设备与会话',
  history: '版本历史',
  audit: '安全审计',
  admin: '账号管理'
}
type Tab = keyof typeof tabs

type PillTone = 'accent' | 'success' | 'warning' | 'danger' | 'muted'

const auditActionMeta: Record<AuditAction, { label: string; tone: PillTone }> = {
  login: { label: '账号登录', tone: 'success' },
  login_failed: { label: '登录失败', tone: 'warning' },
  register: { label: '注册账号', tone: 'accent' },
  logout: { label: '退出登录', tone: 'muted' },
  sync_push: { label: '同步推送', tone: 'accent' },
  revision_restore: { label: '版本恢复', tone: 'warning' },
  session_revoke: { label: '撤销会话', tone: 'warning' },
  sessions_revoke_other: { label: '撤销其他会话', tone: 'warning' },
  password_change: { label: '修改密码', tone: 'warning' },
  admin_create_user: { label: '创建账号', tone: 'accent' },
  admin_disable_user: { label: '停用账号', tone: 'danger' },
  admin_enable_user: { label: '启用账号', tone: 'success' },
  admin_revoke_all: { label: '清空会话', tone: 'danger' },
  admin_reset_password: { label: '重置密码', tone: 'danger' },
  admin_remove_user: { label: '删除账号', tone: 'danger' },
  admin_registration_policy: { label: '注册策略', tone: 'accent' },
  maintenance_prune: { label: '维护清理', tone: 'muted' }
}

const brandIcon = '<span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg></span>'

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  const formatted = unit === 0
    ? String(Math.round(value))
    : value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)
  return `${formatted} ${units[unit]}`
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (days > 0) return hours > 0 ? `${days}天 ${hours}小时` : `${days}天`
  if (hours > 0) return minutes > 0 ? `${hours}小时 ${minutes}分` : `${hours}小时`
  if (minutes > 0) return `${minutes}分 ${secs}秒`
  return `${secs}秒`
}

function pill(label: string, tone: PillTone = 'muted', extraClass = '') {
  const classes = extraClass ? `pill pill-${tone} ${extraClass}` : `pill pill-${tone}`
  return `<span class="${classes}">${escape(label)}</span>`
}

function form(action: string, csrf: string, content: string, className = '') {
  return `<form method="post" action="?action=${action}"${className ? ` class="${className}"` : ''}><input type="hidden" name="csrf" value="${csrf}">${content}</form>`
}

function button(label: string, primary = false, extraClass = '') {
  const classes = [primary ? 'primary' : '', extraClass].filter(Boolean).join(' ')
  return `<button${classes ? ` class="${classes}"` : ''}>${label}</button>`
}

function numberField(name: string, value: number) {
  return `<input type="hidden" name="${name}" value="${value}">`
}

function passwordField(label: string, name: string, fresh: boolean) {
  return `<label>${label}<input name="${name}" type="password" autocomplete="${fresh ? 'new-password' : 'current-password'}" ${fresh ? `minlength="${syncRegistrationPasswordMin}"` : ''} maxlength="${syncPasswordLimit}" required></label>`
}

function credentials(register: boolean, username = '') {
  return `<label>用户名<input name="username" autocomplete="username" value="${escape(username)}" maxlength="${syncUsernameLimit}" required></label>${passwordField(register ? `账号密码（至少 ${syncRegistrationPasswordMin} 个字符）` : '账号密码', 'password', register)}`
}

function time(timestamp: number | null | undefined) {
  if (!timestamp || timestamp <= 0) return '升级前的记录'
  const iso = new Date(timestamp).toISOString()
  return `<time datetime="${iso}">${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC</time>`
}

function pagination(view: Tab, page: number, rows: unknown[], extraQuery = '') {
  if (page === 1 && rows.length <= pageSize) return ''
  const suffix = extraQuery ? `&amp;${extraQuery}` : ''
  return `<nav class="pages" aria-label="分页">${page > 1 ? `<a href="?view=${view}${suffix}&amp;page=${page - 1}">上一页</a>` : ''}<span>第 ${page} 页</span>${rows.length > pageSize ? `<a href="?view=${view}${suffix}&amp;page=${page + 1}">下一页</a>` : ''}</nav>`
}

function renderAuditRow(row: AuditRow, showActor: boolean) {
  const meta = auditActionMeta[row.action] ?? { label: String(row.action), tone: 'muted' as PillTone }
  const actorHtml = showActor ? `<strong class="audit-actor">${escape(row.actorName)}</strong>` : ''
  const detailHtml = row.detail ? `<span class="audit-detail">${escape(row.detail)}</span>` : ''
  const ipHtml = row.ip ? pill(row.ip, 'muted', 'mono') : ''
  return `<li class="audit-row"><div class="audit-main">${pill(meta.label, meta.tone)}${actorHtml}${detailHtml}</div><div class="audit-meta">${ipHtml}<small>${time(row.created)}</small></div></li>`
}

export function layout(title: string, content: string, actor?: Actor, csrf = '', active?: Tab, notice?: Notice, liveRevision?: number) {
  const nav = actor
    ? `<nav class="tabs" aria-label="控制台导航">${(Object.keys(tabs) as Tab[]).filter(tab => tab !== 'admin' || actor.admin).map(tab => `<a href="?view=${tab}"${active === tab ? ' aria-current="page"' : ''}>${tabs[tab]}</a>`).join('')}</nav>`
    : ''
  const live = liveRevision !== undefined
  const main = live
    ? `<div data-live-revision="${liveRevision}">${content}</div><div class="live-bar"><small aria-live="polite" data-live-status></small></div>`
    : content
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#f3f5f9" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#0e1117" media="(prefers-color-scheme: dark)"><title>${escape(title)} · Postern Sync</title><link rel="stylesheet" href="?asset=console.css">${live ? '<script defer src="?asset=live.js"></script>' : ''}</head>
    <body><header><div class="frame top"><a class="brand" href="?">${brandIcon}<span>Postern</span></a><span class="product">同步控制台</span>${actor ? `<div class="account"><span class="user-pill">${escape(actor.username)}</span>${form('logout', csrf, button('退出'))}</div>` : ''}</div>${nav ? `<div class="frame">${nav}</div>` : ''}</header>
    <main class="frame">${notice ? `<p class="notice" role="status">${notices[notice]}</p>` : ''}${main}</main></body></html>`
}

type SignInState = { secure: boolean; notice?: Notice; error?: string; username?: string }
export function signInView(register: boolean, open: boolean, csrf: string, state: SignInState) {
  const title = register ? '创建同步账号' : '登录控制台'
  const switchMode = register
    ? '<a href="?view=login">已有账号，去登录</a>'
    : open ? '<a href="?view=register">注册新账号</a>' : '<span>公开注册已关闭，请联系管理员。</span>'
  const fields = credentials(register, state.username) + button(register ? '创建账号' : '登录', true)
  return layout(title, `<div class="entry">
    <section class="panel login">
      <h1>${title}</h1>
      ${state.error ? `<p class="warning" role="alert">${escape(state.error)}</p>` : ''}
      ${form(register ? 'register' : 'login', csrf, fields, 'stack')}
      <div class="subaction">${switchMode}</div>
    </section>
    <aside class="panel guide">
      <h2>连接桌面客户端</h2>
      <p>打开 Postern 的「偏好设置 → 配置同步」，填写本服务的地址，再使用同一账号登录。</p>
      <p>登录后可以在这里查看工作区版本、恢复历史记录，或撤销设备的访问权限。</p>
      ${state.secure ? '' : '<p class="warning">当前使用 HTTP，账号密码和登录令牌将以明文传输。</p>'}
    </aside></div>`, undefined, '', undefined, state.notice)
}

export function overviewView(summary: VaultSummary, latest?: HistoryRow, recentAudit: AuditRow[] = []) {
  const storageValue = summary.revision ? (summary.encrypted ? '端到端加密' : '旧版明文') : '等待同步'
  const storageDetail = summary.revision
    ? `当前 ${formatBytes(summary.latestBytes)} · 共 ${formatBytes(summary.totalBytes)}`
    : '支持零知识加密存储'
  const latestEncrypted = latest
    ? latest.encrypted === 1 || (latest.encrypted !== 0 && summary.encrypted && latest.revision === summary.revision)
    : false
  const latestBytes = latest ? (latest.bytes && latest.bytes > 0 ? latest.bytes : summary.latestBytes) : 0
  const latestContent = latest
    ? `<div class="latest-meta"><div class="row-title"><strong>版本 ${latest.revision}</strong>${pill(latestEncrypted ? '端到端加密' : '旧版格式', latestEncrypted ? 'success' : 'warning')}${latestBytes > 0 ? pill(formatBytes(latestBytes), 'muted', 'mono') : ''}</div><small>${escape(latest.source ?? '旧版客户端')} · ${time(latest.created)}</small></div>`
    : '<p>在桌面端的「偏好设置 → 配置同步」登录此账号。首次同步完成后，这里会显示新版本。</p>'
  const auditItems = recentAudit.slice(0, 5).map(row => renderAuditRow(row, false)).join('')
  return `<h1>工作区概览</h1>
    <div class="metrics">
      <a href="?view=history"><span>当前版本</span><strong>${summary.revision ? `v${summary.revision}` : '尚未同步'}</strong><small>${summary.revisionCount > 0 ? `共 ${summary.revisionCount} 个历史版本 →` : '查看版本历史 →'}</small></a>
      <a href="?view=sessions"><span>有效会话</span><strong>${summary.activeSessions}</strong><small>管理设备与浏览器 →</small></a>
      <div class="metric-card"><span>加密与存储</span><strong class="metric-text">${storageValue}</strong><small>${storageDetail}</small></div>
      <a href="?view=audit"><span>安全审计</span><strong>${summary.auditCount}</strong><small>查看安全记录 →</small></a>
    </div>
    <section class="panel">
      <div class="panel-head"><h2>最近一次更改</h2>${latest ? '<a class="inline-link" href="?view=history">版本历史 →</a>' : ''}</div>
      ${latestContent}
    </section>
    <section class="panel">
      <div class="panel-head"><h2>最近安全动态</h2><a class="inline-link" href="?view=audit">查看全部 →</a></div>
      ${auditItems ? `<ul class="audit-list compact">${auditItems}</ul>` : '<p class="empty-note">暂无安全审计记录。</p>'}
    </section>`
}

export function sessionView(actor: Actor, rows: SessionRow[], totalSessions: number, page: number, csrf: string) {
  const items = rows.slice(0, pageSize).map(row => {
    const metaParts: string[] = []
    if (row.created && row.created > 0) metaParts.push(`创建 ${time(row.created)}`)
    if (row.lastSeen && row.lastSeen > 0) metaParts.push(`活跃 ${time(row.lastSeen)}`)
    metaParts.push(`到期 ${time(row.expires)}`)
    const ipBadge = row.ip ? pill(row.ip, 'muted', 'mono') : ''
    return `<li><div><div class="row-title"><strong>${escape(row.label)}</strong>${pill(row.kind === 'web' ? '网页' : '桌面端', row.kind === 'web' ? 'accent' : 'muted')}${row.id === actor.sessionId ? pill('当前会话', 'success') : ''}</div><div class="meta-row"><small>${metaParts.join(' · ')}</small>${ipBadge}</div></div>${form('revoke', csrf, `<input type="hidden" name="session" value="${escape(row.id)}">` + button('撤销会话'))}</li>`
  }).join('')
  const revokeOthersForm = totalSessions > 1
    ? form('revoke-others', csrf, button('撤销其他全部会话', false, 'danger-outline'))
    : ''
  return `<div class="section-head"><div><h1>设备与会话</h1><p class="lede">撤销后，该设备需重新登录才能继续访问。</p></div>${revokeOthersForm}</div>
    <ul class="index">${items || '<li>本页没有会话。</li>'}</ul>${pagination('sessions', page, rows)}
    <details class="panel"><summary>修改我的密码</summary><p>保存后，包括当前浏览器在内的所有会话都将退出。</p>${form('password', csrf, passwordField('当前密码', 'current', false) + passwordField('新密码（至少 12 个字符）', 'password', true) + button('修改密码并退出', true), 'stack narrow')}</details>`
}

export function historyView(rows: HistoryRow[], head: number, headEncrypted: boolean, page: number) {
  const items = rows.slice(0, pageSize).map(row => {
    const isEncrypted = row.encrypted === 1 || (row.encrypted == null && headEncrypted && row.revision === head)
    const badge = pill(isEncrypted ? '端到端加密' : '旧版格式', isEncrypted ? 'success' : 'warning')
    const sizeText = row.bytes && row.bytes > 0 ? ` · <span class="mono">${formatBytes(row.bytes)}</span>` : ''
    const actionHtml = row.revision === head
      ? '<span class="state">当前版本</span>'
      : headEncrypted && row.encrypted === 0
        ? '<span class="muted-pill">不可恢复（未加密）</span>'
        : `<a class="action-link" href="?view=restore&amp;from=${row.revision}&amp;head=${head}">恢复此版本</a>`
    return `<li><div><div class="row-title"><strong>版本 ${row.revision}</strong>${badge}</div><small>${escape(row.source ?? '旧版客户端')} · ${time(row.created)}${sizeText}</small></div>${actionHtml}</li>`
  }).join('')
  return `<h1>版本历史</h1><p class="lede">每次同步提交更改后，会在这里保留一份工作区记录。</p><ul class="index">${items || '<li>暂无版本记录。</li>'}</ul>${pagination('history', page, rows)}`
}

export function restoreView(from: number, head: number, csrf: string) {
  return `<h1>恢复版本 ${from}</h1><section class="panel narrow"><p>主机、凭据和偏好设置将恢复为版本 ${from} 的内容，并同步到此账号的设备。当前版本 ${head} 将保留在历史中。</p>
    ${form('restore', csrf, numberField('from', from) + numberField('head', head) + button('确认恢复', true) + ' <a class="action-link" href="?view=history">返回版本历史</a>', 'actions')}</section>`
}

export function auditView(rows: AuditRow[], scope: AuditScope, isAdmin: boolean, page: number) {
  const items = rows.slice(0, pageSize).map(row => renderAuditRow(row, true)).join('')
  const scopeSwitch = isAdmin
    ? `<nav class="scope-tabs" aria-label="审计范围"><a href="?view=audit&amp;scope=mine"${scope === 'mine' ? ' aria-current="page"' : ''}>我的记录</a><a href="?view=audit&amp;scope=all"${scope === 'all' ? ' aria-current="page"' : ''}>全局事件</a></nav>`
    : ''
  const subtitle = scope === 'all'
    ? '查看全站账号登录、同步推送与管理操作记录。'
    : '查看当前账号的登录、会话管理与版本恢复记录。'
  return `<div class="section-head"><div><h1>安全审计</h1><p class="lede">${subtitle}</p></div>${scopeSwitch}</div>
    <ul class="audit-list">${items || '<li class="audit-empty">本页暂无安全审计记录。</li>'}</ul>${pagination('audit', page, rows, scope === 'all' ? 'scope=all' : '')}`
}

export function adminView(
  rows: AccountRow[],
  open: boolean,
  page: number,
  csrf: string,
  stats?: DatabaseStats,
  live?: NotificationMetrics,
  uptimeSeconds?: number
) {
  const telemetry = stats && live
    ? `<section class="telemetry-grid" aria-label="服务运行概览">
        <div class="telemetry-card"><span>服务账号</span><strong>${stats.users}</strong><small>${stats.admins} 管理员${stats.disabledUsers ? ` · ${stats.disabledUsers} 已停用` : ''}</small></div>
        <div class="telemetry-card"><span>活跃会话</span><strong>${stats.activeSessions}</strong><small>当前有效令牌</small></div>
        <div class="telemetry-card"><span>版本总数</span><strong>${stats.totalRevisions}</strong><small>审计记录 ${stats.totalAuditLogs} 条</small></div>
        <div class="telemetry-card"><span>实时订阅</span><strong>${live.totalSubscribers}</strong><small>SSE ${live.streamSubscribers} · 轮询 ${live.pollWaiters}</small></div>
        <div class="telemetry-card"><span>数据库体积</span><strong class="mono">${formatBytes(stats.dbBytes)}</strong><small>Schema v${stats.schemaVersion}</small></div>
        <div class="telemetry-card"><span>运行时间</span><strong>${formatDuration(uptimeSeconds ?? 0)}</strong><small>${live.connectedUsers} 位在线用户</small></div>
      </section>`
    : ''
  const controls = (row: AccountRow) => {
    const target = `<input type="hidden" name="user" value="${escape(row.id)}">`
    const remove = form('remove', csrf, target + '<label>输入完整用户名确认删除<input name="confirmation" required autocomplete="off"></label>' + button('永久删除账号'), 'stack narrow')
    const reset = form('reset', csrf, target + passwordField('新密码（至少 12 个字符）', 'password', true) + button('重置密码'), 'stack narrow')
    return `<details>
      <summary>管理 ${escape(row.name)}</summary>
      <div class="manage">
        <p>停用账号或重置密码会撤销该账号的全部会话。历史版本会保留。</p>
        <div class="actions">
          ${form(row.disabled ? 'enable' : 'disable', csrf, target + button(row.disabled ? '启用账号' : '停用账号'))}
          ${form('revoke-all', csrf, target + button('撤销全部会话'))}
        </div>
        ${reset}
        <details class="danger">
          <summary>删除账号</summary>
          <p>此账号的服务端版本和全部会话将被删除。设备上已保存的配置会保留。</p>
          ${remove}
        </details>
      </div></details>`
  }
  const items = rows.slice(0, pageSize).map(row => {
    const statusBadge = row.admin
      ? pill('管理员', 'accent')
      : row.disabled ? pill('已停用', 'danger') : pill('已启用', 'success')
    return `<li class="user"><div><div class="row-title"><strong>${escape(row.name)}</strong>${statusBadge}</div><small>${row.sessions} 个会话 · ${row.revision ? `版本 ${row.revision}` : '尚未同步'}</small></div>${row.admin ? '' : controls(row)}</li>`
  }).join('')
  return `<h1>账号管理</h1>
    ${telemetry}
    <section class="policy panel"><div><h2>公开注册</h2><p>${open ? '网页和桌面端均可注册。' : '仅管理员可创建账号。'}</p></div>${form('registration', csrf, `<input type="hidden" name="open" value="${open ? 'no' : 'yes'}">` + button(open ? '关闭公开注册' : '开放注册'))}</section>
    <section class="maintenance panel"><div><h2>快捷维护</h2><p>清理已过期会话、30 天前请求回执及超限审计记录，保留工作区版本历史。</p></div>${form('prune', csrf, button('清理过期会话与旧回执'))}</section>
    <details class="panel"><summary>创建普通账号</summary>${form('create', csrf, credentials(true) + button('创建账号', true), 'stack narrow')}</details>
    <h2>服务账号</h2><ul class="index">${items || '<li>本页没有账号。</li>'}</ul>${pagination('admin', page, rows)}`
}

export function errorView(message: string) {
  return layout('操作未完成', `<section class="panel narrow"><h1>操作未完成</h1><p role="alert">${escape(message)}</p><a class="action-link" href="?">返回控制台</a></section>`)
}
