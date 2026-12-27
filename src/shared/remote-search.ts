import type { RemoteText } from './api'
import type { PreviewChunk } from './remote-preview'

export const searchLimits = {
  files: 200, matches: 500, bytes: 32 * 1024 * 1024, skipExamples: 20, query: 128
}
export type RemoteSearchInput = {
  sessionId: string; searchId: string; path: string; filename: string; extension: string; content: string
}
export type RemoteSearchSave = {
  sessionId: string; searchId: string; directory: string; path: string; revision: string; replacement: string
}
// The matching words fit exactly between the context fragments. Keep every
// occurrence on a line together so a literal replacement preview is unambiguous.
export type SearchLine = { line: number; fragments: string[] }
export type SearchFile = {
  path: string; size: number; revision?: string; matches: number; lines: SearchLine[]; partial?: boolean
}
export type RemoteSearchResult = {
  files: SearchFile[]; visited: number; readBytes: number; matches: number; maxFileBytes: number
  skipped: number; examples: { path: string; reason: string }[]; truncated?: string
}
export interface RemoteSearchAPI {
  searchRemoteDirectory(input: RemoteSearchInput): Promise<RemoteSearchResult>
  cancelRemoteSearch(sessionId: string, searchId: string): Promise<void>
  readRemoteSearchFile(sessionId: string, path: string, revision: string, searchId?: string): Promise<RemoteText>
  saveRemoteSearchFile?(input: RemoteSearchSave): Promise<void>
}

export type PreviewProgress = { bytes: number; size: number; matches: number }

// Each preview page contains only complete UTF-8 code points. Carry the suffix
// which may start the next match, excluding all previously matched characters.
export async function searchPreview(query: string, read: (offset: number) => Promise<PreviewChunk>,
  progress: (value: PreviewProgress) => void, signal: AbortSignal) {
  if (!query || query.length > searchLimits.query || /\p{Cs}/u.test(query)) throw new Error('请输入有效的搜索内容。')
  const encoder = new TextEncoder(), offsets: number[] = []
  const length = (s: string) => encoder.encode(s).length
  let carry = '', offset = 0, size: number | undefined, matches = 0, grew = false
  while (true) {
    signal.throwIfAborted()
    const page = await read(offset)
    signal.throwIfAborted()
    size ??= page.size
    if (page.start !== offset || page.size < size || page.end > page.size ||
        (page.end <= offset && !page.incomplete && offset < size)) {
      throw new Error('搜索期间文件已变化，请重新搜索。')
    }
    // A live log can keep growing. Stop at its original length even if an
    // append completed a previously unfinished code point.
    grew ||= page.size > size
    let part = page.text, incomplete = !!page.incomplete && page.end < size
    if (page.end > size) {
      const prefix = encoder.encode(part).subarray(0, size - offset)
      part = new TextDecoder('utf-8', { ignoreBOM: true }).decode(prefix, { stream: true })
      incomplete = length(part) < prefix.length
    }
    const text: string = carry + part
    let cursor = 0, base = offset - length(carry), previous = 0
    for (let index = text.indexOf(query); index >= 0; index = text.indexOf(query, cursor)) {
      if (offsets.length < searchLimits.matches) {
        base += length(text.slice(previous, index))
        offsets.push(base)
        previous = index
      }
      matches++
      cursor = index + query.length
    }
    offset = Math.min(page.end, size)
    progress({ bytes: offset, size, matches })
    if (offset === size || page.incomplete) return { offsets, matches, incomplete, grew }
    let start = Math.max(cursor, text.length - query.length + 1)
    if (/[\uDC00-\uDFFF]/.test(text.charAt(start))) start++
    carry = text.slice(start)
  }
}
