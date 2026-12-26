import { z } from 'zod'
import type { LocalFolder, LocalLocation, UploadResult } from './api'

export const maxDirectoryEntries = 5000
export const maxDirectoryDepth = 32
export const maxVerifyFile = 32 * 1024 * 1024
export const maxVerifyTotal = 128 * 1024 * 1024

function validPath(path: string) {
  return path === '/' || (path.startsWith('/') && !/[\\\p{Cc}]/u.test(path) &&
    path.slice(1).split('/').every(name => name && name !== '.' && name !== '..'))
}

export const directoryPathSchema = z.string().min(1).max(4096).refine(validPath, '请输入完整的远程目录路径。')
const digest = z.string().regex(/^[a-f0-9]{64}$/)
// A workspace remembers where to pair. Only the native picker can issue a new rootId.
export const directoryPairSchema = z.strictObject({
  local: z.string().min(1).max(255).refine(value => !/[\\/\p{Cc}]/u.test(value) && value !== '.' && value !== '..'),
  remote: directoryPathSchema, identity: digest, scope: digest
})
export type DirectoryPair = z.infer<typeof directoryPairSchema>

export function counterpart(from: string, to: string, path: string): string | null {
  if (![from, to, path].every(validPath)) return null
  if (path === from) return to
  const prefix = from === '/' ? '/' : from + '/'
  if (!path.startsWith(prefix)) return null
  return (to === '/' ? '/' : to + '/') + path.slice(prefix.length)
}

const rule = z.string().trim().min(1).max(128).refine(value =>
  !/[\\\p{Cc}]/u.test(value) && value.indexOf('*') === value.lastIndexOf('*') &&
  value.replace(/\/$/, '').split('/').every(name => !!name && name !== '.' && name !== '..'),
  '排除规则请使用文件名或相对路径，每条最多一个 *。')

export const directoryOptionsSchema = z.strictObject({
  direction: z.enum(['upload', 'download']), policy: z.enum(['skip', 'newer', 'manual']),
  verify: z.boolean(), exclude: z.array(rule).max(32, '最多设置 32 条排除规则。')
})
export type DirectoryOptions = z.infer<typeof directoryOptionsSchema>
export const directoryJobName = z.string().trim().min(1).max(60).refine(value => !/\p{Cc}/u.test(value))
export const directoryJobSchema = z.strictObject({
  id: z.string().uuid(), name: directoryJobName, pair: directoryPairSchema, options: directoryOptionsSchema
})
export type DirectoryJob = z.infer<typeof directoryJobSchema>

export type DirectoryInfo = { kind: 'file' | 'folder' | 'unsupported'; size: number; modified: number }
export type DirectoryRow = {
  path: string
  local?: DirectoryInfo
  remote?: DirectoryInfo
  status: 'local-only' | 'remote-only' | 'local-newer' | 'remote-newer' | 'different' | 'same'
    | 'conflict' | 'unsafe' | 'uncertain' | 'unverified'
  action: 'skip' | 'create' | 'overwrite'
}
export type DirectoryReview = { id: string; rows: DirectoryRow[]; excluded: number }
export type DirectoryScan = {
  sessionId: string; scanId: string; local: LocalLocation; remote: string; options: DirectoryOptions
}
export type DirectoryTransfer = { sessionId: string; id: string; rows: number[]; overwrite: boolean }
export type DirectorySave = Omit<DirectoryScan, 'scanId'> & { name: string; id?: string }

export interface DirectoryAPI {
  pairDirectories(sessionId: string, local: LocalLocation, remote: string): Promise<DirectoryPair>
  authorizeDirectory(sessionId: string, pair: DirectoryPair): Promise<LocalFolder | null>
  compareDirectories(input: DirectoryScan): Promise<DirectoryReview>
  cancelDirectoryScan(sessionId: string, scanId: string): Promise<void>
  transferDirectory(input: DirectoryTransfer): Promise<UploadResult>
  directoryJobs(sessionId: string): Promise<DirectoryJob[]>
  saveDirectoryJob(input: DirectorySave): Promise<DirectoryJob>
  removeDirectoryJob(sessionId: string, id: string): Promise<void>
}
