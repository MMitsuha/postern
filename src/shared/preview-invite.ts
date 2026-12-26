import { z } from 'zod'
import type { Host } from './schema'

export const previewInviteRequest = z.strictObject({
  sessionId: z.string().min(1).max(100),
  host: z.enum(['127.0.0.1', '::1']),
  port: z.number().int().min(1).max(65535),
  protocol: z.enum(['http', 'https']),
  minutes: z.union([z.literal(5), z.literal(15), z.literal(30)])
})
export type PreviewInviteRequest = z.infer<typeof previewInviteRequest>

export function allowsMobilePreview(host: Host) {
  return !host.proxyJumpId && !host.transport && !host.proxy && !host.routeReview &&
    !('temporary' in host) && !('team' in host)
}
