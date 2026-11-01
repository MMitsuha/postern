import type { Host } from '../shared/schema'
export type View = 'workspace' | 'identities' | 'snippets' | 'files' | 'forwards' | 'backup' | 'settings'
export type Session = { id: string; host: Host; password?: string; status: 'connecting' | 'connected' | 'closed' | 'error'; error?: string }
export type Notify = (message: string, type?: 'success' | 'error') => void
