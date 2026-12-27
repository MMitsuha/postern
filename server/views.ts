import type { Actor, AccountRow, SessionRow } from './accounts'
import { pageSize } from './accounts'
import type { AuditAction, AuditRow } from './audit'
import type { DatabaseStats } from './database'
import type { NotificationMetrics } from './notifications'
import type { HistoryRow, WorkspaceSummary } from './store'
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
  pruned: '已清理过期会话和旧记录。'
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

function pill(label: string, tone: PillTone = 'muted') {
  return `<span class="pill pill-${tone}">${escape(label)}</span>`
}

function address(ip: string | null | undefined) {
  return ip ? `<small class="mono">${escape(ip)}</small>` : ''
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

function revisionSource(row: HistoryRow) {
  return `${escape(row.source ?? '旧版客户端')} · ${time(row.created)}`
}

function encryptionBadge(encrypted: boolean | undefined) {
  if (encrypted === undefined) return pill('旧版格式', 'warning')
  return encrypted ? pill('端到端加密', 'success') : pill('未启用端到端加密', 'warning')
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
  return `<li class="audit-row"><div class="audit-main">${pill(meta.label, meta.tone)}${actorHtml}${detailHtml}</div><div class="audit-meta">${address(row.ip)}<small>${time(row.created)}</small></div></li>`
}

export function layout(title: string, content: string, actor?: Actor, csrf = '', active?: Tab, notice?: Notice, liveRevision?: number) {
  const nav = actor
    ? `<nav class="tabs" aria-label="控制台导航">${(Object.keys(tabs) as Tab[]).filter(tab => tab !== 'admin' || actor.admin).map(tab => `<a href="?view=${tab}"${active === tab ? ' aria-current="page"' : ''}>${tabs[tab]}</a>`).join('')}</nav>`
    : ''
  const live = liveRevision !== undefined
  const main = live
    ? `<div data-live-revision="${liveRevision}">${content}</div><small aria-live="polite" data-live-status></small>`
    : content
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#f3f5f9" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#0e1117" media="(prefers-color-scheme: dark)"><title>${escape(title)} · Postern Sync</title><link rel="stylesheet" href="?asset=console.css">${live ? '<script defer src="?asset=live.js"></script>' : ''}</head>
    <body><header><div class="frame top"><strong>Postern 同步控制台</strong>${actor ? `<div class="account"><span>${escape(actor.username)}</span>${form('logout', csrf, button('退出'))}</div>` : ''}</div>${nav ? `<div class="frame">${nav}</div>` : ''}</header>
    <main class="frame">${notice ? `<p class="notice" role="status">${notices[notice]}</p>` : ''}${main}</main></body></html>`
}

type SignInState = { secure: boolean; notice?: Notice; error?: string; username?: string }
export function signInView(register: boolean, open: boolean, csrf: string, state: SignInState) {
  const title = register ? '创建同步账号' : '登录控制台'
  const switchMode = register
    ? '<a href="?view=login">返回登录</a>'
    : open ? '<a href="?view=register">注册新账号</a>' : '<span>公开注册已关闭，请联系管理员。</span>'
  const fields = credentials(register, state.username) + button(register ? '创建账号' : '登录', true)
  return layout(title, `<section class="panel login">
      <h1>${title}</h1>
      ${state.secure ? '' : '<p class="warning">当前使用 HTTP，账号密码和登录令牌将以明文传输。</p>'}
      ${state.error ? `<p class="warning" role="alert">${escape(state.error)}</p>` : ''}
      ${form(register ? 'register' : 'login', csrf, fields, 'stack')}
      <div class="subaction">${switchMode}</div>
    </section>`, undefined, '', undefined, state.notice)
}

export function overviewView(summary: WorkspaceSummary, latest?: HistoryRow, recentAudit: AuditRow[] = []) {
  const revision = summary.revision
    ? `<dt>当前版本</dt><dd class="row-title"><strong>v${summary.revision}</strong>${encryptionBadge(summary.encrypted)} ${formatBytes(summary.latestBytes)}</dd>
       ${latest ? `<dt>最近更改</dt><dd>${revisionSource(latest)}</dd>` : ''}
       <dt>存储用量</dt><dd>${summary.revisionCount} 个版本，共 ${formatBytes(summary.totalBytes)}</dd>`
    : '<dt>尚未同步</dt><dd>在桌面端「偏好设置 → 配置同步」或手机端「加密同步」中填写此服务器地址，用同一账号登录。</dd>'
  const auditItems = recentAudit.slice(0, 5).map(row => renderAuditRow(row, false)).join('')
  return `<h1>工作区概览</h1>
    <dl class="facts panel">
      ${revision}
      <dt>有效会话</dt><dd>${summary.activeSessions}</dd>
      <dt>审计记录</dt><dd>${summary.auditCount} 条</dd>
    </dl>
    <h2>最近活动</h2>
    <ul class="audit-list">${auditItems || '<li class="audit-empty">暂无记录。</li>'}</ul>`
}

export function sessionView(actor: Actor, rows: SessionRow[], totalSessions: number, page: number, csrf: string) {
  const items = rows.slice(0, pageSize).map(row => {
    const metaParts: string[] = []
    if (row.created && row.created > 0) metaParts.push(`创建 ${time(row.created)}`)
    if (row.lastSeen && row.lastSeen > 0) metaParts.push(`活跃 ${time(row.lastSeen)}`)
    metaParts.push(`到期 ${time(row.expires)}`)
    const action = row.id === actor.sessionId
      ? pill('当前会话', 'success')
      : form('revoke', csrf, `<input type="hidden" name="session" value="${escape(row.id)}">` + button('撤销会话'))
    return `<li><div><div class="row-title"><strong>${escape(row.label)}</strong>${pill(row.kind === 'web' ? '网页' : '桌面端', row.kind === 'web' ? 'accent' : 'muted')}</div><div class="meta-row"><small>${metaParts.join(' · ')}</small>${address(row.ip)}</div></div>${action}</li>`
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
    const isEncrypted = row.revision === head ? headEncrypted : row.encrypted == null ? undefined : row.encrypted === 1
    const sizeText = row.bytes && row.bytes > 0 ? ` · <span class="mono">${formatBytes(row.bytes)}</span>` : ''
    const actionHtml = row.revision === head
      ? pill('当前版本', 'accent')
      : headEncrypted && row.encrypted === 0
        ? pill('不可恢复（未加密）')
        : `<a class="action-link" href="?view=restore&amp;from=${row.revision}&amp;head=${head}">恢复此版本</a>`
    return `<li><div><div class="row-title"><strong>版本 ${row.revision}</strong>${encryptionBadge(isEncrypted)}</div><small>${revisionSource(row)}${sizeText}</small></div>${actionHtml}</li>`
  }).join('')
  return `<h1>版本历史</h1><ul class="index">${items || '<li>暂无版本记录。</li>'}</ul>${pagination('history', page, rows)}`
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
  return `<div class="section-head"><h1>安全审计</h1>${scopeSwitch}</div>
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
  const serviceStatus = stats && live
    ? `<details class="panel"><summary>服务状态</summary>
        <dl class="facts">
          <dt>账号</dt><dd>${stats.users} 个，其中管理员 ${stats.admins} 个，已停用 ${stats.disabledUsers} 个</dd>
          <dt>有效会话</dt><dd>${stats.activeSessions} 个，${live.connectedUsers} 人在线</dd>
          <dt>实时订阅</dt><dd>共 ${live.totalSubscribers} 个，SSE ${live.streamSubscribers} 个，轮询 ${live.pollWaiters} 个</dd>
          <dt>记录</dt><dd>${stats.totalRevisions} 个版本，${stats.totalAuditLogs} 条审计记录</dd>
          <dt>数据库</dt><dd>${formatBytes(stats.dbBytes)} · Schema v${stats.schemaVersion}</dd>
          <dt>运行时间</dt><dd>${formatDuration(uptimeSeconds ?? 0)}</dd>
        </dl>
      </details>`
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
    <section class="setting panel"><div><h2>公开注册</h2><p>${open ? '任何人都可以注册同步账号。' : '仅管理员可创建账号。'}</p></div>${form('registration', csrf, `<input type="hidden" name="open" value="${open ? 'no' : 'yes'}">` + button(open ? '关闭公开注册' : '开放注册'))}</section>
    <section class="setting panel"><div><h2>清理记录</h2><p>删除过期会话、30 天前的回执，以及超出保留上限的版本和审计记录。</p></div>${form('prune', csrf, button('立即清理'))}</section>
    ${serviceStatus}
    <details class="panel"><summary>创建普通账号</summary>${form('create', csrf, credentials(true) + button('创建账号', true), 'stack narrow')}</details>
    <h2>账号列表</h2><ul class="index">${items || '<li>本页没有账号。</li>'}</ul>${pagination('admin', page, rows)}`
}

export function errorView(message: string) {
  return layout('操作未完成', `<section class="panel narrow"><h1>操作未完成</h1><p role="alert">${escape(message)}</p><a class="action-link" href="?">返回控制台</a></section>`)
}
