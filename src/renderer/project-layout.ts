import type { Host, Workspace } from '../shared/schema'
import { hostRef, matchesHostRef, type SyncedProject } from '../shared/continuity'
import { allowsMobilePreview } from '../shared/preview-invite'
import { matchesRoute } from '../shared/connection-route'
import { validDirectory } from '../shared/shell'
import type { Session } from './types'
import { captureLayout, restoreLayout, supportsProjectPorts } from './session-layout'
import type { SplitLayout } from './split-layout'

type Entry = SyncedProject['entries'][number]
const key = (account: string, id: string) => 'postern.project-layout.v1.' + account + '.' + id

export function newProject(sessions: Session[], workspace: Workspace): SyncedProject {
  const entries = sessions.filter(s => supportsProjectPorts(s) && allowsMobilePreview(s.host) &&
    matchesRoute(s.host, s.route, workspace.hosts)).map(s => {
    const cwd = s.shell?.cwd || s.launch?.cwd || ''
    return { ...hostRef(s.host), cwd: cwd.startsWith('/') && validDirectory(cwd) ? cwd : '', ports: s.projectPorts ?? [] }
  })
  return { id: crypto.randomUUID(), name: '', entries, snippetIds: [] }
}

export function matchEntries(project: SyncedProject, sessions: Session[]) {
  const remaining = sessions.filter(supportsProjectPorts)
  const found: Session[] = []
  for (const entry of project.entries) {
    const i = remaining.findIndex(s => matchesHostRef(s.host, entry))
    if (i === -1) return
    found.push(...remaining.splice(i, 1))
  }
  return found
}

export function forgetProjectLayout(account: string, id: string) {
  localStorage.removeItem(key(account, id))
}

export async function rememberProjectLayout(account: string, project: SyncedProject, sessions: Session[],
  workspace: Workspace, active: string, split: SplitLayout | null) {
  const matched = matchEntries(project, sessions)
  if (!matched) return false
  const snapshot = await captureLayout(matched, workspace.hosts, active, split)
  if (!snapshot) return false
  localStorage.setItem(key(account, project.id), snapshot)
  return true
}

function resolveEntry(entry: Entry, hosts: Host[]): Session {
  const host = hosts.find(h => matchesHostRef(h, entry))
  if (!host) throw new Error('项目中的主机已更改或缺失。请同步主机库或编辑项目。')
  if (entry.cwd && !validDirectory(entry.cwd)) throw new Error('项目工作目录无效，请重新设置。')
  return {
    id: crypto.randomUUID(), status: 'restored', host, route: [], projectPorts: entry.ports,
    ...(entry.cwd ? { launch: { cwd: entry.cwd, command: '', shell: 'Bash' as const } } : {})
  }
}

export async function projectLayout(account: string, project: SyncedProject, workspace: Workspace) {
  const sessions = project.entries.map(entry => ({
    ...resolveEntry(entry, workspace.hosts), projectSnippetIds: project.snippetIds
  }))
  if (project.snippetIds.some(id => !workspace.snippets.some(s => s.id === id))) {
    throw new Error('项目中的片段已删除或未同步，请编辑项目重新选择。')
  }
  let local: string | null = null
  try { local = localStorage.getItem(key(account, project.id)) } catch { /* Optional per-device preference. */ }
  const saved = await restoreLayout(local, workspace.hosts)
  if (saved.sessions.length !== sessions.length || saved.sessions.some((s,i) =>
    !!s.tool || !matchesHostRef(s.host, project.entries[i]))) {
    return { sessions, active: sessions[0].id, split: null }
  }
  // Only use the local tab ids, focus and split geometry. All actions come
  // from the validated project and the current host library.
  for (const [i, session] of sessions.entries()) session.id = saved.sessions[i].id
  return { sessions, active: saved.active ?? sessions[0].id, split: saved.split }
}
