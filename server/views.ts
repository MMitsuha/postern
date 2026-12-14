import type { Actor, AccountRow, SessionRow } from './accounts'
import { pageSize } from './accounts'
import type { HistoryRow } from './store'
import { syncPasswordLimit, syncRegistrationPasswordMin, syncUsernameLimit } from '../src/shared/sync-auth'

function escape(text: string) {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
}
export const notices = {
  removed: '账号及其服务端版本历史已删除。', created: '账号已创建。', disabled: '账号已停用，所有会话已撤销。', enabled: '账号已启用，可以重新登录。',
  revoked: '所选会话已撤销。', signedOut: '已退出登录。', revokedAll: '该账号的所有会话已撤销。',
  password: '密码已更新，所有设备需重新登录。', registration: '注册策略已保存。', restored: '版本已恢复，在线设备将自动接收更改。'
}
export type Notice = keyof typeof notices
const tabs = { overview: '工作区概览', sessions: '设备与会话', history: '版本历史', admin: '账号管理' }
type Tab = keyof typeof tabs
function form(action: string, csrf: string, content: string, className = '') {
  return `<form method="post" action="?action=${action}" class="${className}"><input type="hidden" name="csrf" value="${csrf}">${content}</form>`
}
function button(label: string, primary = false) { return `<button${primary ? ' class="primary"' : ''}>${label}</button>` }
function numberField(name: string, value: number) { return `<input type="hidden" name="${name}" value="${value}">` }
function passwordField(label: string, name: string, fresh: boolean) {
  return `<label>${label}<input name="${name}" type="password" autocomplete="${fresh ? 'new-password' : 'current-password'}" ${fresh ? `minlength="${syncRegistrationPasswordMin}"` : ''} maxlength="${syncPasswordLimit}" required></label>`
}
function credentials(register: boolean, username = '') {
  return `<label>用户名<input name="username" autocomplete="username" value="${escape(username)}" maxlength="${syncUsernameLimit}" required></label>${passwordField(register ? `账号密码（至少 ${syncRegistrationPasswordMin} 个字符）` : '账号密码', 'password', register)}`
}
function time(timestamp: number | null) {
  if (!timestamp) return '升级前的记录'
  const iso = new Date(timestamp).toISOString()
  return `<time datetime="${iso}">${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC</time>`
}
function pagination(view: Tab, page: number, rows: unknown[]) {
  if (page === 1 && rows.length <= pageSize) return ''
  return `<nav class="pages" aria-label="分页">${page > 1 ? `<a href="?view=${view}&amp;page=${page - 1}">上一页</a>` : ''}<span>第 ${page} 页</span>${rows.length > pageSize ? `<a href="?view=${view}&amp;page=${page + 1}">下一页</a>` : ''}</nav>`
}
export function layout(title: string, content: string, actor?: Actor, csrf = '', active?: Tab, notice?: Notice, liveRevision?: number) {
  const nav = actor ? `<nav class="tabs" aria-label="控制台导航">${(Object.keys(tabs) as Tab[]).filter(tab => tab !== 'admin' || actor.admin).map(tab => `<a href="?view=${tab}"${active === tab ? ' aria-current="page"' : ''}>${tabs[tab]}</a>`).join('')}</nav>` : ''
  const live = liveRevision !== undefined
  const main = live ? `<div data-live-revision="${liveRevision}">${content}</div><small aria-live="polite" data-live-status></small>` : content
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)} · Postern Sync</title><link rel="stylesheet" href="?asset=console.css">${live ? '<script defer src="?asset=live.js"></script>' : ''}</head>
    <body><header><div class="frame top"><a class="brand" href="?">Postern</a><span class="product">同步控制台</span>${actor ? `<div class="account"><span>${escape(actor.username)}</span>${form('logout', csrf, button('退出'))}</div>` : ''}</div><div class="frame">${nav}</div></header>
    <main class="frame">${notice ? `<p class="notice" role="status">${notices[notice]}</p>` : ''}${main}</main></body></html>`
}
type SignInState = { secure: boolean; notice?: Notice; error?: string; username?: string }
export function signInView(register: boolean, open: boolean, csrf: string, state: SignInState) {
  const title = register ? '创建同步账号' : '登录控制台'
  const switchMode = register ? '<a href="?view=login">已有账号，去登录</a>' : open ? '<a href="?view=register">注册新账号</a>' : '<span>公开注册已关闭，请联系管理员。</span>'
  const fields = credentials(register, state.username) + button(register ? '创建账号' : '登录', true)
  return layout(title, `<div class="entry">
    <section class="panel login">
      <h1>${title}</h1>
      ${state.error ? `<p class="warning" role="alert">${escape(state.error)}</p>` : ''}
      ${form(register ? 'register' : 'login', csrf, fields, 'stack')}
      <div class="subaction">${switchMode}</div>
    </section>
    <aside class="guide">
      <h2>连接桌面客户端</h2>
      <p>打开 Postern 的「偏好设置 → 配置同步」，填写本服务的地址，再使用同一账号登录。</p>
      <p>登录后可以在这里查看工作区版本、恢复历史记录，或撤销设备的访问权限。</p>
      ${state.secure ? '' : '<p class="warning">当前使用 HTTP，账号密码和登录令牌将以明文传输。</p>'}
    </aside></div>`, undefined, '', undefined, state.notice)
}
export function overviewView(revision: number, sessions: number, latest?: HistoryRow) {
  return `<h1>工作区概览</h1><div class="metrics"><a href="?view=history"><span>当前版本</span><strong>${revision ? `v${revision}` : '尚未同步'}</strong><small>查看版本历史 →</small></a><a href="?view=sessions"><span>有效会话</span><strong>${sessions}</strong><small>管理设备与浏览器 →</small></a></div>
    <section class="panel"><h2>最近一次更改</h2>${latest ? `<p>版本 ${latest.revision} · ${escape(latest.source ?? '旧版客户端')}</p><small>${time(latest.created)}</small>` : '<p>在桌面端的「偏好设置 → 配置同步」登录此账号。首次同步完成后，这里会显示新版本。</p>'}</section>`
}
export function sessionView(actor: Actor, rows: SessionRow[], page: number, csrf: string) {
  const items = rows.slice(0, pageSize).map(row => `<li><div><strong>${escape(row.label)}</strong><small>${row.kind === 'web' ? '网页' : '桌面端'}${row.id === actor.sessionId ? ' · 当前会话' : ''} · 到期 ${time(row.expires)}</small></div>${form('revoke', csrf, `<input type="hidden" name="session" value="${escape(row.id)}">` + button('撤销会话'))}</li>`).join('')
  return `<h1>设备与会话</h1><p class="lede">撤销后，该设备需重新登录才能继续访问。</p><ul class="index">${items || '<li>本页没有会话。</li>'}</ul>${pagination('sessions', page, rows)}
    <details class="panel"><summary>修改我的密码</summary><p>保存后，包括当前浏览器在内的所有会话都将退出。</p>${form('password', csrf, passwordField('当前密码', 'current', false) + passwordField('新密码（至少 12 个字符）', 'password', true) + button('修改密码并退出', true), 'stack narrow')}</details>`
}
export function historyView(rows: HistoryRow[], head: number, page: number) {
  const items = rows.slice(0, pageSize).map(row => `<li><div><strong>版本 ${row.revision}</strong><small>${escape(row.source ?? '旧版客户端')} · ${time(row.created)}</small></div>${row.revision === head ? '<span class="state">当前版本</span>' : `<a href="?view=restore&amp;from=${row.revision}&amp;head=${head}">恢复此版本</a>`}</li>`).join('')
  return `<h1>版本历史</h1><p class="lede">每次同步提交更改后，会在这里保留一份工作区记录。</p><ul class="index">${items || '<li>暂无版本记录。</li>'}</ul>${pagination('history', page, rows)}`
}
export function restoreView(from: number, head: number, csrf: string) {
  return `<h1>恢复版本 ${from}</h1><section class="panel narrow"><p>主机、凭据和偏好设置将恢复为版本 ${from} 的内容，并同步到此账号的设备。当前版本 ${head} 将保留在历史中。</p>
    ${form('restore', csrf, numberField('from', from) + numberField('head', head) + button('确认恢复', true) + ' <a href="?view=history">返回版本历史</a>', 'actions')}</section>`
}
export function adminView(rows: AccountRow[], open: boolean, page: number, csrf: string) {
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
  const items = rows.slice(0, pageSize).map(row => `<li class="user"><div><strong>${escape(row.name)}</strong><small>${row.admin ? '管理员' : row.disabled ? '已停用' : '已启用'} · ${row.sessions} 个会话 · ${row.revision ? `版本 ${row.revision}` : '尚未同步'}</small></div>${row.admin ? '' : controls(row)}</li>`).join('')
  return `<h1>账号管理</h1><section class="policy panel"><div><h2>公开注册</h2><p>${open ? '网页和桌面端均可注册。' : '仅管理员可创建账号。'}</p></div>${form('registration', csrf, `<input type="hidden" name="open" value="${open ? 'no' : 'yes'}">` + button(open ? '关闭公开注册' : '开放注册'))}</section>
    <details class="panel"><summary>创建普通账号</summary>${form('create', csrf, credentials(true) + button('创建账号', true), 'stack narrow')}</details>
    <h2>服务账号</h2><ul class="index">${items || '<li>本页没有账号。</li>'}</ul>${pagination('admin', page, rows)}`
}
export function errorView(message: string) {
  return layout('操作未完成', `<section class="panel narrow"><h1>操作未完成</h1><p role="alert">${escape(message)}</p><a href="?">返回控制台</a></section>`)
}
