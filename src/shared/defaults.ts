import { settingsSchema, type Workspace } from './schema'

export function createWorkspace(): Workspace {
  return {
    version: 1,
    hosts: [],
    identities: [],
    snippets: [],
    settings: settingsSchema.parse({}),
    cloud: { endpoint: '', username: '', hasPassword: false, lastBackup: '' }
  }
}
