import { z } from 'zod'
import { legacySyncDocumentSchema, syncDocumentSchema } from './sync'

export const documentLimit = 20 * 1024 * 1024
export const syncInfoSchema = z.object({ service: z.literal('postern-sync'), protocol: z.literal(2), registrationOpen: z.boolean() })
export type SyncServerInfo = z.infer<typeof syncInfoSchema> | { protocol: 1 }
export const deviceNameSchema = z.string().trim().min(1).max(100).regex(/^[\x20-\x7e]+$/)
export const workspaceIdSchema = z.string().regex(/^[a-f0-9]{32}$/)
export const deviceSessionSchema = z.object({ protocol: z.literal(2), vault: z.literal(true).optional(), token: z.string().regex(/^[a-f0-9]{64}$/), workspaceId: workspaceIdSchema })
export const revisionQuerySchema = z.strictObject({ revision: z.number().int().nonnegative() })
const currentRequestSchema = z.strictObject({
  baseRevision: z.number().int().positive().nullable(), document: syncDocumentSchema,
  requestId: z.string().regex(/^[\da-f]{64}$/).optional()
})
export const syncRequestSchema = z.union([currentRequestSchema, currentRequestSchema.extend({
  document: legacySyncDocumentSchema, requestId: currentRequestSchema.shape.requestId.unwrap()
})])
