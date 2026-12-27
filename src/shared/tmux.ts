import { z } from 'zod'
import { terminalInputLimit } from './terminal-input'

export const tmuxNameHint = '名称可用 1–64 位英文字母、数字、下划线和连字符，不能以连字符开头。'
export function validTmuxName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(value)
}

const sessionId = z.string().min(1).max(100)
const clientId = z.string().uuid()
const name = z.string().refine(validTmuxName, tmuxNameHint)
const size = { cols: z.number().int().min(10).max(500), rows: z.number().int().min(2).max(300) }

export const tmuxRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), sessionId }),
  z.strictObject({ action: z.literal('create'), sessionId, name }),
  z.strictObject({ action: z.literal('rename'), sessionId, name, newName: name }),
  z.strictObject({ action: z.literal('attach'), sessionId, clientId, name, ...size }),
  z.strictObject({ action: z.literal('resize'), sessionId, clientId, ...size }),
  z.strictObject({ action: z.literal('write'), sessionId, clientId, data: z.string().max(terminalInputLimit) }),
  z.strictObject({ action: z.literal('detach'), sessionId, clientId })
])

export type TmuxRequest = z.infer<typeof tmuxRequest>
export type TmuxSession = { name: string; windows: number; clients: number }
export type TmuxEvent = { sessionId: string; clientId: string } & (
  | { type: 'data'; data: string }
  | { type: 'closed'; error?: string }
)
export interface TmuxAPI {
  tmux(request: TmuxRequest): Promise<TmuxSession[] | void>
  onTmux(callback: (event: TmuxEvent) => void): () => void
}
