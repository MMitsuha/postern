import { posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { z } from 'zod'
import { directoryPathSchema, maxDirectoryDepth, maxDirectoryEntries } from '../src/shared/directory'
import { searchLimits, type RemoteSearchInput, type RemoteSearchResult, type RemoteSearchSave, type SearchLine } from '../src/shared/remote-search'
import { trashFolder } from '../src/shared/remote-trash'
import type { SSHService } from './ssh'
import { assertRemoteDirectory, directoryNames } from './directory-scan'
import { cancelRemoteWrites, maxTextBytes, readRemoteText, remoteInfo, remoteWriteGuard } from './sftp-remote'
import { validRemoteName } from './sftp-transfer'

const id = z.string().min(1).max(100)
const request = z.strictObject({ sessionId: id, searchId: id })
const filter = z.string().max(searchLimits.query).refine(value => !/[\0\r\n]|\p{Cs}/u.test(value), '请输入有效的单行文本。')
const extensions = (value: string) => value.split(/[,，]/).map(item => item.trim().replace(/^\./, '').toLowerCase())
const searchPath = directoryPathSchema.refine(path => !path.toLowerCase().split('/').includes(trashFolder) &&
  !/[\p{Cs}\uFFFD\u202a-\u202e\u2066-\u2069]/u.test(path), '不能搜索回收站或无效路径。')
const query = request.extend({
  path: searchPath, filename: filter, content: filter,
  extension: filter.refine(value => !value || extensions(value).every(item => !!item && !/[\s*?/\\]/.test(item)),
    '请输入扩展名，多个扩展名用逗号分隔。')
}).refine(value => !!(value.filename || value.content || value.extension), '请至少输入一个搜索条件。')
const review = z.strictObject({ sessionId: id, path: searchPath, revision: z.string().regex(/^[0-9a-f]{64}$/) })
export const searchSaveSchema = review.extend({
  searchId: id, directory: searchPath,
  replacement: z.string().max(512).refine(value => !/[\0\r\n]|\p{Cs}/u.test(value), '请输入有效的单行文本。')
})
type Register = <T>(channel: string, schema: z.ZodType<T>, action: (input: T) => unknown) => void
type Check = () => void

// Race cancellation with network calls. A stalled server need not answer before
// the dialog closes. A late reply can release a handle but cannot resume work.
const active = new Map<string, { searchId?: string; cancel: Check }>()
// Keep the literal query and approved revisions, never the contents of a file.
type Review = {
  channel: SFTPWrapper; searchId: string; directory: string; content: string
  revisions: Map<string, string>; release: Check; unlocked: Check
}
const reviews = new Map<string, Review>()
const stale = '搜索结果已失效，请重新搜索。'

export function cancelRemoteSearches() {
  cancelRemoteWrites()
  for (const task of active.values()) task.cancel()
  for (const review of reviews.values()) review.release()
}

export function approvedReplacement(input: RemoteSearchSave) {
  const { sessionId, path, directory, searchId, revision, replacement } = input
  const entry = reviews.get(sessionId)
  if (!entry || entry.searchId !== searchId || entry.directory !== directory ||
      !entry.content || entry.revisions.get(path) !== revision) throw new Error(stale)
  entry.unlocked()
  return {
    check(channel: SFTPWrapper) {
      entry.unlocked()
      if (channel !== entry.channel || reviews.get(sessionId) !== entry || entry.revisions.get(path) !== revision) {
        throw new Error(stale)
      }
    },
    file: { revision, replace: (text: string) => text.split(entry.content).join(replacement) },
    finish() {
      entry.revisions.delete(path)
      if (!entry.revisions.size) entry.release()
    }
  }
}

async function run<T>(sessionId: string, searchId: string | undefined, work: (check: Check) => Promise<T>) {
  active.get(sessionId)?.cancel()
  const cancelled = new Error('搜索已取消。')
  let stop!: (error: Error) => void
  const interrupted = new Promise<never>((_, reject) => { stop = reject })
  const task = { searchId, cancel: () => { active.delete(sessionId); stop(cancelled) } }
  active.set(sessionId, task)
  const check = () => { if (active.get(sessionId) !== task) throw cancelled }
  const timeout = setTimeout(() => stop(new Error('搜索超时，请缩小范围后重试。')), 5 * 60 * 1000)
  try {
    const result = await Promise.race([work(check), interrupted])
    check()
    return result
  } finally {
    clearTimeout(timeout)
    if (active.get(sessionId) === task) active.delete(sessionId)
  }
}

export function registerRemoteSearch(handle: Register, ssh: Pick<SSHService, 'getSftp'>) {
  handle('sftp:search-directory', query, input => run(input.sessionId, input.searchId, async check => {
    const unlocked = remoteWriteGuard()
    reviews.get(input.sessionId)?.release()
    const sftp = await ssh.getSftp(input.sessionId)
    check()
    const result = await searchDirectory(sftp, input, check)
    check()
    if (sftp !== await ssh.getSftp(input.sessionId)) throw new Error('连接已变化，请重新搜索。')
    check()
    unlocked()
    const revisions = new Map<string, string>()
    for (const file of result.files) if (file.revision) revisions.set(file.path, file.revision)
    if (revisions.size) {
      const release = () => {
        if (reviews.get(input.sessionId)?.release === release) reviews.delete(input.sessionId)
        sftp.off?.('close', release)
      }
      reviews.set(input.sessionId, {
        channel: sftp, searchId: input.searchId, directory: input.path, content: input.content, revisions, release, unlocked
      })
      sftp.once?.('close', release)
    }
    return result
  }))
  handle('sftp:cancel-search', request, ({ sessionId, searchId }) => {
    const task = active.get(sessionId)
    if (task?.searchId === searchId) task.cancel()
    const entry = reviews.get(sessionId)
    if (entry?.searchId === searchId) entry.release()
  })
  handle('sftp:read-search-file', review.extend({ searchId: id.optional() }), ({ sessionId, path, revision, searchId }) => run(sessionId, searchId, async check => {
    const entry = reviews.get(sessionId)
    const sftp = await ssh.getSftp(sessionId)
    check()
    if (!entry || entry.channel !== sftp || reviews.get(sessionId) !== entry ||
        (searchId && entry.searchId !== searchId) || entry.revisions.get(path) !== revision) throw new Error(stale)
    entry.unlocked()
    await assertRemoteDirectory(sftp, posix.dirname(path), check)
    check()
    const latest = await readRemoteText(sftp, path, check)
    if (latest.revision !== revision) throw new Error('文件已变化，请重新搜索。')
    check()
    await assertRemoteDirectory(sftp, posix.dirname(path), check)
    check()
    if (sftp !== await ssh.getSftp(sessionId)) throw new Error('连接已变化，请重新搜索。')
    if (reviews.get(sessionId) !== entry) throw new Error(stale)
    entry.unlocked()
    return latest
  }))
}

// Limit context on either side without splitting a Unicode scalar. A long line
// may contain several changed regions, all of which must be shown for review.
function context(text: string, start: number, end: number, left: boolean, right: boolean) {
  if (end - start <= 48 * (Number(left) + Number(right))) return text.slice(start, end)
  let prefix = start + 48, suffix = end - 48
  if (/[\uDC00-\uDFFF]/.test(text.charAt(prefix))) prefix--
  if (/[\uDC00-\uDFFF]/.test(text.charAt(suffix))) suffix++
  return (left ? text.slice(start, prefix) : '') + '…' + (right ? text.slice(suffix, end) : '')
}

function matchLines(text: string, content: string, limit: number) {
  const lines: SearchLine[] = []
  const breaks = /\r\n?|\n/g
  let line = 1, start = 0, end = breaks.exec(text), matches = 0, cursor = 0
  for (let index = text.indexOf(content); index >= 0; index = text.indexOf(content, cursor)) {
    while (end && end.index < index) {
      start = end.index + end[0].length
      end = breaks.exec(text)
      line++
    }
    const fragments: string[] = []
    cursor = start
    while (index >= 0 && index < (end?.index ?? text.length)) {
      fragments.push(context(text, cursor, index, !!fragments.length, true))
      cursor = index + content.length
      if (++matches === limit) break
      index = text.indexOf(content, cursor)
    }
    fragments.push(context(text, cursor, end?.index ?? text.length, true, false))
    lines.push({ line, fragments })
    if (matches === limit) return { lines, matches, partial: text.indexOf(content, cursor) >= 0 }
  }
  return { lines, matches }
}

async function searchDirectory(sftp: SFTPWrapper, input: RemoteSearchInput, check: Check) {
  const result: RemoteSearchResult = {
    files: [], visited: 0, readBytes: 0, matches: 0, maxFileBytes: maxTextBytes, skipped: 0, examples: []
  }
  const filename = input.filename.toLowerCase(), suffixes = input.extension ? extensions(input.extension) : []
  const pending = [{ path: input.path, depth: 1 }]
  function skip(path: string, reason: string) {
    result.skipped++
    if (result.examples.length < searchLimits.skipExamples) result.examples.push({ path, reason })
  }
  async function inspect(path: string, name: string, depth: number) {
    const info = await remoteInfo(sftp, path)
    check()
    if (info.isDirectory()) {
      if (depth >= maxDirectoryDepth) return skip(path, '目录层级过深')
      pending.push({ path, depth: depth + 1 })
      return
    }
    if (!info.isFile()) return skip(path, '链接或特殊文件')
    const lower = name.toLowerCase()
    if (!lower.includes(filename) || (suffixes.length && !suffixes.some(ext => lower.endsWith('.' + ext)))) return
    const size = info.size
    if (!Number.isSafeInteger(size) || size < 0) return skip(path, '文件大小未知')
    if (!input.content) {
      result.files.push({ path, size, lines: [], matches: 0 })
      return
    }
    if (size > maxTextBytes) return skip(path, '文件超过 1 MB')
    if (result.readBytes + size > searchLimits.bytes) return skip(path, '超出总读取上限')
    const file = await readRemoteText(sftp, path, bytes => {
      check()
      result.readBytes += bytes
      if (result.readBytes > searchLimits.bytes) throw new Error('超出总读取上限')
    })
    check()
    if (Buffer.byteLength(file.text) !== size) return skip(path, '读取时文件已变化')
    const found = matchLines(file.text, input.content, searchLimits.matches - result.matches)
    if (!found.matches) return
    result.matches += found.matches
    result.files.push({ path, size, ...found, revision: found.partial ? undefined : file.revision })
  }

  // One directory handle and at most one file stream open at a time.
  while (pending.length) {
    const { path, depth } = pending.pop()!
    const seen = new Set<string>()
    check()
    try {
      await assertRemoteDirectory(sftp, path, check)
      check()
      for await (const name of directoryNames(sftp, path, check)) {
        check()
        if (result.visited >= maxDirectoryEntries || result.files.length >= searchLimits.files || result.matches >= searchLimits.matches) {
          result.truncated = '已达到目录项或匹配结果上限，请缩小搜索范围。'
          return result
        }
        result.visited++
        if (!validRemoteName(name) || name.length > 255 || /[\\\p{Cc}\p{Cs}\uFFFD\u202a-\u202e\u2066-\u2069]/u.test(name) || seen.has(name)) {
          skip(path, '无效或重复的文件名')
          continue
        }
        seen.add(name)
        const child = posix.join(path, name)
        if (name.toLowerCase() === trashFolder) {
          skip(child, '远程回收站')
          continue
        }
        if (child.length > 4096 || /^\.postern-[0-9a-f-]{36}\.(part|tmp)$/.test(name)) {
          skip(path, '路径过长或临时文件')
          continue
        }
        try { await inspect(child, name, depth) }
        catch (e) {
          check()
          skip(child, e instanceof Error ? e.message.slice(0, 160) : '无法读取')
        }
        if (result.files.at(-1)?.partial) {
          result.truncated = '已达到匹配结果上限，未完整展示的文件不能替换。'
          return result
        }
      }
    } catch (e) {
      check()
      if (path === input.path) throw e
      skip(path, '无法打开子目录或路径已变化')
    }
  }
  return result
}
