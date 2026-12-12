import { extname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'

const reservedWindowsName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

function localNameKey(name: string): string {
  return name.normalize('NFC').toLowerCase()
}

// Remote servers may legally expose names that are unsafe or meaningful on
// the local filesystem (backslashes, drive colons, device names). Download
// names are sanitized to one safe path component before any local write.
export function safeDownloadName(remotePath: string): string | null {
  const base = posix.basename(remotePath)
  if (!base || base === '.' || base === '..') return null
  let name = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '')
  if (!name || name === '.' || name === '..') return null
  if (reservedWindowsName.test(name)) name = `_${name}`
  return name
}

export type DownloadTarget = { source: string; name: string; target: string }
export type DownloadPlan = { targets: DownloadTarget[]; skipped: { name: string; error: string }[] }

export function planDownloadTargets(remotePaths: string[], destination: string, single: boolean): DownloadPlan {
  const targets: DownloadTarget[] = []
  const skipped: DownloadPlan['skipped'] = []
  if (single) {
    targets.push({ source: remotePaths[0], name: posix.basename(remotePaths[0]), target: destination })
    return { targets, skipped }
  }
  const root = resolve(destination)
  const used = new Set<string>()
  for (const source of remotePaths) {
    const safe = safeDownloadName(source)
    if (!safe) { skipped.push({ name: posix.basename(source) || source, error: '无法为此远端文件名生成本机名称。' }); continue }
    const extension = extname(safe), stem = extension ? safe.slice(0, -extension.length) : safe
    let name = safe, index = 1
    while (used.has(localNameKey(name))) name = `${stem} (${++index})${extension}`
    used.add(localNameKey(name))
    const target = resolve(join(root, name))
    const location = relative(root, target)
    if (!location || location === '..' || location.startsWith(`..${sep}`) || isAbsolute(location)) {
      skipped.push({ name: posix.basename(source), error: '远端文件名无法安全写入所选文件夹。' })
      continue
    }
    targets.push({ source, name, target })
  }
  return { targets, skipped }
}
