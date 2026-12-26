import type { IBuffer, IBufferLine, ILink, ILinkProvider, IMarker, Terminal } from '@xterm/xterm'
import { validDirectory } from '../shared/shell'
import type { FileTarget } from './terminal-files'

type LinkValue = string | FileTarget
type Match = { start: number; text: string; value: LinkValue }

// A terminal row is untrusted text. Only turn it into a navigation request on
// an explicit modifier-click. Reserve whole URL spans before looking for paths.
const webPattern = /(?:https?:\/\/|www\.)[^\s"'`<>\\\p{Cc}\p{Cf}]+/giu
const locationPattern = /:(\d{1,8})(?::(\d{1,8}))?$/
const filePattern = /(^|[\s([{=,，：])(?:"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|[^\s"'`<>()\[\]{},;，。：]+)(?::\d+(?::\d+)?)?/gu
const rowLimit = 80

function webLinks(text: string): Match[] {
  const links: Match[] = []
  for (const match of text.matchAll(webPattern)) {
    let label = match[0].replace(/[.,;，。；]+$/u, '')
    for (const [left, right] of [['(', ')'], ['[', ']'], ['{', '}']]) {
      if (!label.endsWith(right)) continue
      const extra = label.split(right).length - label.split(left).length
      for (let i = 0; i < extra && label.endsWith(right); i++) label = label.slice(0, -1)
    }
    const value = /^www\./i.test(label) ? `https://${label}` : label
    if (value.length <= 2000) links.push({ start: match.index, text: label, value })
  }
  return links
}

export function findLinks(text: string, files: boolean): Match[] {
  const links = webLinks(text)
  if (!files || !/[/:]/.test(text)) return links
  const urls = links.slice()
  let urlIndex = 0
  for (const match of text.matchAll(filePattern)) {
    const start = match.index + match[1].length
    while (urlIndex < urls.length && urls[urlIndex].start + urls[urlIndex].text.length <= start) urlIndex++
    if (urls[urlIndex] && urls[urlIndex].start < match.index + match[0].length) continue
    const label = text.slice(start, match.index + match[0].length).replace(/[.:]+$/, '')
    const location = locationPattern.exec(label)
    let path = location ? label.slice(0, location.index) : label
    if (/^["'`]/.test(path) && path[0] === path.at(-1)) path = path.slice(1, -1)
    if (!path || path.length > 4096 || /[\p{Cc}\p{Cf}:\\|<>]/u.test(path) || path.includes('//')) continue
    if (!/^(?:\/|~\/|\.{1,2}\/|[\p{L}_@.][^\s/]*\/).+/u.test(path) &&
      !(location && /^[\p{L}_.-][^/]*\.[\p{L}\d]+$/u.test(path))) continue
    const value: FileTarget = { path }
    if (location) {
      value.line = Number(location[1])
      if (location[2]) value.column = Number(location[2])
    }
    links.push({ start, text: label, value })
  }
  return links.sort((a, b) => a.start - b.start)
}

export function resolveFileTarget(target: FileTarget, cwd?: string, home?: string): FileTarget | undefined {
  const inHome = target.path.startsWith('~/')
  const base = target.path.startsWith('/') ? '/' : inHome ? home : cwd
  if (!base?.startsWith('/') || !validDirectory(base)) return
  const path = base + '/' + (inHome ? target.path.slice(2) : target.path)
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  const absolute = '/' + parts.join('/')
  return validDirectory(absolute) ? { ...target, path: absolute } : undefined
}

// When a wide glyph cannot fit, xterm leaves a null cell at the right margin.
// Only omit that padding. A space explicitly printed at the margin is content.
function contentLength(line: IBufferLine, next?: IBufferLine, columns = line.length) {
  const length = Math.min(line.length, columns)
  return next?.isWrapped && next.getCell(0)?.getWidth() === 2 && line.getCell(length - 1)?.getChars() === ''
    ? length - 1 : length
}

// Only read changed rows near the cursor after xterm has processed escape codes.
// The caller supplies the lower bound so a reconnect cannot rediscover old ports.
export function visibleUrls(buffer: IBuffer, from: number): string[] {
  const end = buffer.baseY + buffer.cursorY
  const urls: string[] = []
  let text = ''
  for (let y = Math.max(0, from, end - rowLimit); y <= end; y++) {
    const line = buffer.getLine(y)
    if (!line) continue
    const next = y < end ? buffer.getLine(y + 1) : undefined
    text += line.translateToString(!next?.isWrapped, 0, contentLength(line, next))
    if (!next?.isWrapped) {
      if (/https?:\/\//i.test(text)) for (const link of webLinks(text)) urls.push(link.text)
      text = ''
    } else if (text.length > 4096) text = text.slice(-2000)
  }
  return urls
}

// Track the first changed row across scrollback eviction. Scan the parsed
// display at most ten times per second, including during a stream of logs.
export function watchPreviewUrls(term: Terminal, receive: (urls: string[]) => void) {
  let first: IMarker | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  function reset() {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    first?.dispose()
    first = undefined
  }
  const parsed = term.onWriteParsed(() => {
    if (!first || timer !== undefined) return
    timer = setTimeout(() => {
      const from = first?.line
      reset()
      const buffer = term.buffer.active
      if (from === undefined || buffer.type !== 'normal') return
      const urls = visibleUrls(buffer, from)
      if (urls.length) receive(urls)
    }, 100)
  })
  return {
    mark() {
      const buffer = term.buffer.active
      if (first || buffer.type !== 'normal') return
      const cursor = buffer.baseY + buffer.cursorY
      let row = cursor
      while (row > 0 && cursor - row < rowLimit && buffer.getLine(row)?.isWrapped) row--
      first = term.registerMarker(row - cursor)
    },
    reset,
    dispose() { parsed.dispose(); reset() }
  }
}

export function linkProvider(term: { buffer: { active: IBuffer }; cols: number }, files: () => boolean,
  open: (value: LinkValue) => void): ILinkProvider {
  return {
    provideLinks(lineNumber, callback) {
      const buffer = term.buffer.active
      let top = lineNumber - 1
      while (top > 0 && buffer.getLine(top)?.isWrapped && lineNumber - top <= rowLimit) top--
      let text = ''
      // Regex offsets count UTF-16 units. xterm ranges count cells, starting at 1.
      const cells: { x: number; y: number; width: number }[] = []
      for (let y = top; y < buffer.length && y <= top + rowLimit && text.length < 8192; y++) {
        const line = buffer.getLine(y)
        if (!line || (y > top && !line.isWrapped)) break
        const length = contentLength(line, buffer.getLine(y + 1), term.cols)
        for (let x = 0; x < length; x++) {
          const cell = line.getCell(x)
          if (!cell || !cell.getWidth()) continue
          const chars = cell.getChars() || ' '
          const position = { x: x + 1, y: y + 1, width: cell.getWidth() }
          text += chars
          for (let i = 0; i < chars.length; i++) cells.push(position)
        }
      }
      const links: ILink[] = []
      for (const match of findLinks(text, files())) {
        const start = cells[match.start], last = cells[match.start + match.text.length - 1]
        if (!start || !last || start.y > lineNumber || last.y < lineNumber) continue
        links.push({
          range: { start: { x: start.x, y: start.y }, end: { x: last.x + last.width - 1, y: last.y } },
          text: match.text,
          activate: event => { if (event.metaKey || event.ctrlKey) open(match.value) }
        })
      }
      callback(links.length ? links : undefined)
    }
  }
}
