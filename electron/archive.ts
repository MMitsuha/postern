import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { reveal } from './private-files'
import type { FileHandle } from 'node:fs/promises'
import { mkdir, open, readdir, lstat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import type { LogMatch } from '../src/shared/desktop'

export function logName() {
  return new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID() + '.plog'
}
export async function archiveFile(directory: string, encrypted = false) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if (encrypted) return join(directory, logName())
  return join(directory, new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID() + '.log')
}

export async function pruneArchives(directory: string, active: Set<string>, days = 30, mb = 256) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const files = (await readdir(directory))
    .filter((n) => /^[0-9a-fTZ.-]+\.plog$/.test(n))
    .sort()
    .reverse()
  let total = 0
  for (const name of files) {
    const path = join(directory, name)
    const info = await lstat(path).catch(() => null)
    if (!info?.isFile() || info.nlink !== 1) continue
    if (!active.has(path) && (Date.now() - info.mtimeMs > days * 86400000 || total + info.size > mb * 1048576)) {
      await unlink(path).catch(() => {})
    } else total += info.size
  }
}
export async function* plainBlocks(file: FileHandle, name: string, key?: Buffer) {
  let tail = '',
    index = 0
  for await (const block of file.createReadStream({ encoding: 'utf8', autoClose: false })) {
    if (name.endsWith('.log')) {
      yield String(block)
      continue
    }
    if (!key) throw new Error('请先解锁系统密钥库。')
    const rows = (tail + block).split('\n')
    tail = rows.pop()!
    if (tail.length > 8 * 1024 * 1024) throw new Error('日志格式无效。')
    for (const row of rows) yield reveal(key, 'archive/' + name + '/' + index++, row)
  }
}
export async function readArchive(directory: string, name: string, key?: Buffer) {
  if (!/^[0-9a-fTZ.-]+\.plog$/.test(name)) throw new Error('日志名称无效。')
  const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    let result = ''
    for await (const text of plainBlocks(file, name, key)) {
      result += text
      if (result.length > 16 * 1024 * 1024) throw new Error('日志过大。')
    }
    return stripVTControlCharacters(result)
  } finally {
    await file.close()
  }
}

export async function searchArchive(directory: string, query: string, key?: Buffer): Promise<LogMatch[]> {
  const result: LogMatch[] = []
  const needle = query.trim().toLowerCase()
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter((f) => f.isFile() && /\.p?log$/.test(f.name))
    .map((f) => f.name)
    .sort()
    .reverse()
  for (const name of files) {
    const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      let line = 0,
        tail = ''
      for await (const block of plainBlocks(file, name, key)) {
        const rows = (tail + block).split('\n')
        tail = rows.pop()!
        if (tail.length > 65536) {
          rows.push(tail.slice(0, 65536))
          tail = tail.slice(65536)
        }
        for (const row of rows) {
          line++
          if (!needle && line !== 2) continue
          const text = stripVTControlCharacters(row).replace(/\p{Cc}/gu, ' ')
          const pos = text.toLowerCase().indexOf(needle)
          if (pos >= 0) result.push({ name, line, text: text.slice(Math.max(0, pos - 100), pos + 260) })
          if (result.length >= 200) return result
        }
        if (!needle && line >= 2) break
      }
      if (needle && tail && stripVTControlCharacters(tail).toLowerCase().includes(needle)) {
        const text = stripVTControlCharacters(tail).replace(/\p{Cc}/gu, ' ')
        result.push({
          name,
          line: line + 1,
          text: text.slice(Math.max(0, text.toLowerCase().indexOf(needle) - 100)).slice(0, 360)
        })
      }
      if (result.length >= 200) break
    } finally {
      await file.close()
    }
  }
  return result
}
