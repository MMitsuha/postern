import { z } from 'zod'
import { workspaceIdSchema } from '../src/shared/sync-protocol'
import { deviceItemSchema, matchesHostRef, projectUpdate } from '../src/shared/continuity'
import { allowsMobilePreview } from '../src/shared/preview-invite'
import { matchesRoute } from '../src/shared/connection-route'
import { deviceNotes, loadProjects, saveProjects, sendDeviceNote } from './continuity'
import type { SSHService } from './ssh'
import type { Store } from './store'

type Register = <T>(channel: string, schema: z.ZodType<T>, action: (input: T) => unknown) => void
export function registerContinuity(handle: Register, store: Store, ssh: SSHService, allowed: (sessionId?: string) => boolean) {
  const session = z.strictObject({ sessionId: z.string().min(1).max(100), workspaceId: workspaceIdSchema })
  function currentAccount(workspaceId: string) {
    const account = store.teamSession()
    if (account.workspace !== workspaceId) throw new Error('同步账号已变化，请重新打开。')
    return account
  }
  function target(id: string) {
    const host = ssh.describe(id)
    if (!host || !allowed(id) || !ssh.personalConnection(id) || !allowsMobilePreview(host) ||
        !matchesRoute(host, [], store.workspace.hosts)) throw new Error('请先连接同一账号下已保存的个人直连主机。')
    return host
  }
  function check(token: string) {
    if (!allowed() || store.teamSession().token !== token) throw new Error('工作区状态已变化，请重试。')
  }
  handle('handoff:list', session, async ({ sessionId, workspaceId }) => {
    const host = target(sessionId), account = currentAccount(workspaceId)
    const notes = await deviceNotes(account)
    check(account.token)
    if (target(sessionId) !== host) throw new Error('连接已变化，请重新接收。')
    return notes.filter(note => matchesHostRef(host, note))
  })
  handle('handoff:send', session.extend({ item: deviceItemSchema }), async ({ sessionId, item, workspaceId }) => {
    const host = target(sessionId), account = currentAccount(workspaceId)
    const expires = await sendDeviceNote(account, host, item)
    check(account.token)
    return expires
  })
  handle('projects:load', z.undefined(), async () => {
    const account = store.teamSession()
    const doc = await loadProjects(account)
    check(account.token)
    return { ...doc, workspaceId: account.workspace }
  })
  handle('projects:save', projectUpdate, async input => {
    const account = currentAccount(input.workspaceId)
    const revision = await saveProjects(account, input.revision, input.items)
    check(account.token)
    return revision
  })
}
