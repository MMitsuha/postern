// Only recognize the retired, untouched defaults. User-created entries and
// defaults edited into real hosts or customized snippets are preserved.
const retiredSnippets: Record<string, readonly [string, string, string]> = {
  'sn-disk': ['磁盘使用情况', 'df -h', '系统维护'],
  'sn-memory': ['内存快照', 'free -h', '系统维护'],
  'sn-uptime': ['运行时间与负载', 'uptime', '系统维护'],
  'sn-containers': ['运行中的容器', 'docker ps', '容器']
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
export function removeLegacyExamples(input: unknown): unknown {
  if (!isRecord(input)) return input
  return {
    ...input,
    hosts: Array.isArray(input.hosts) ? input.hosts.filter(host => !isRecord(host) || host.demo !== true).map(host => {
      if (!isRecord(host)) return host
      const { demo: _retired, ...data } = host
      return data
    }) : input.hosts,
    snippets: Array.isArray(input.snippets) ? input.snippets.filter(snippet => {
      if (!isRecord(snippet) || typeof snippet.id !== 'string' || !Object.hasOwn(retiredSnippets, snippet.id)) return true
      const [name, command, group] = retiredSnippets[snippet.id]
      return snippet.name !== name || snippet.command !== command || snippet.group !== group
    }) : input.snippets
  }
}
