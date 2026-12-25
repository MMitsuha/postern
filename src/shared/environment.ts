export function environment(text = ''): Record<string, string> {
  const rows: Array<[string, string]> = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const i = line.indexOf('=')
    const key = line.slice(0, i).trim(),
      value = line.slice(i + 1)
    if (i < 1 || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || key === '__proto__' || /[\p{Cc}]/u.test(value))
      throw new Error('环境变量须为每行一个 NAME=value。')
    rows.push([key, value])
  }
  if (rows.length > 64 || new Set(rows.map(([k]) => k)).size !== rows.length)
    throw new Error('最多 64 个环境变量，名称不能重复。')
  return Object.fromEntries(rows)
}
export function validEnvironment(text: string) {
  try {
    environment(text)
    return true
  } catch {
    return false
  }
}
