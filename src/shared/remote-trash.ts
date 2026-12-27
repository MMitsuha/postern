import { z } from 'zod'
import type { RemoteFile } from './api'
import { directoryPathSchema } from './directory'
import { maxFileSelection } from './schema'

export const trashFolder = '.postern-trash'
export const trashPathError = '回收站是保留目录，请通过“目录工具”恢复项目。'

export function isTrashPath(path: string) {
  return path.toLowerCase().split(/[\\/]/).includes(trashFolder)
}

const invalidName = /[\\/\p{Cc}\p{Cs}\uFFFD\u202a-\u202e\u2066-\u2069]/u

export function trashableName(name: string) {
  return name.length > 0 && name.length <= 255 && name !== '.' && name !== '..' &&
    !isTrashPath(name) && !invalidName.test(name)
}

export const trashDirectory = directoryPathSchema.refine(path =>
  path !== '/' && path.slice(1).split('/').every(trashableName), '此目录不支持远程回收站。')

export const trashSelection = z.array(z.strictObject({
  name: z.string().refine(trashableName),
  size: z.number().int().nonnegative(), mode: z.number().int().min(0).max(0o7777),
  modified: z.number().int().nonnegative(), isDirectory: z.boolean(), isSymlink: z.literal(false)
})).min(1).max(maxFileSelection).refine(items => new Set(items.map(file => file.name)).size === items.length)

export function canTrashSelection(directory: string, items: RemoteFile[]) {
  return trashDirectory.safeParse(directory).success && trashSelection.safeParse(items).success
}

export type RemoteTrashItem = { id: string; name: string; size: number; isDirectory: boolean; movedAt: number }
export type TrashReview = { reviewId: string; entries: RemoteTrashItem[]; skipped: number; earlier?: string }

export interface RemoteTrashAPI {
  listRemoteTrash(sessionId: string, directory: string, items?: RemoteFile[], before?: string): Promise<TrashReview>
  moveToRemoteTrash(sessionId: string, directory: string, reviewId: string): Promise<number>
  restoreRemoteTrash(sessionId: string, directory: string, reviewId: string, itemId: string): Promise<void>
}
