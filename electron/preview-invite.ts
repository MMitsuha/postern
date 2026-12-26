import { createHmac, randomUUID } from 'node:crypto'
import type { PreviewInviteRequest } from '../src/shared/preview-invite'
import type { Host } from '../src/shared/schema'
import { sealSyncPayload } from './crypto'
import { publishPreview } from './sync'

export async function sendPreviewInvite(
  source: { endpoint: string; token: string; workspace: string; key: string },
  host: Host,
  target: Omit<PreviewInviteRequest, 'sessionId'>
) {
  const id = randomUUID()
  const expiresAt = Date.now() + target.minutes * 60_000
  const key = createHmac('sha256', Buffer.from(source.key, 'hex')).update('postern/preview/v1/' + source.workspace).digest()
  let box: string
  try {
    box = sealSyncPayload({
      version: 1, id, expiresAt, hostId: host.id, address: host.address, username: host.username, sshPort: host.port,
      host: target.host, port: target.port, protocol: target.protocol
    }, key)
  } finally { key.fill(0) }
  await publishPreview(source.endpoint, source.token, { id, expiresAt, box })
  return expiresAt
}
