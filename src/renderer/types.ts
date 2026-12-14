import type { Host } from '../shared/schema'
export type View = 'workspace' | 'identities' | 'snippets' | 'files' | 'forwards' | 'backup' | 'settings'
export type Tool = 'files' | 'forwards'
export type Session = { id: string; tool?: Tool; attempt?: number; host: Host & { temporary?: true }; password?: string; status: 'restored' | 'connecting' | 'connected' | 'closed' | 'error'; error?: string }
export type Notify = (message: string, type?: 'success' | 'error') => void
