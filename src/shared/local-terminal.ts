import { z } from 'zod'

export const profileIdSchema = z.enum(['login', 'zsh', 'bash', 'fish', 'sh', 'pwsh', 'powershell', 'cmd', 'wsl'])
export type LocalProfile = { id: z.infer<typeof profileIdSchema>; label: string }
export const localOpenSchema = z.strictObject({
  sessionId: z.string().min(1).max(100), profileId: profileIdSchema,
  cols: z.number().int().min(10).max(500), rows: z.number().int().min(2).max(300)
})
export type LocalOpen = z.infer<typeof localOpenSchema>
