import { maxChainLength, sameConnectionTarget, type Host } from './schema'

// Stored in connection order, outermost gateway first. Never repair a route by dropping a hop.
export function gatewayRoute(target: Host, hosts: Host[]): Host[] {
  const route: Host[] = []
  const seen = new Set<string>()
  let host = target
  for (;;) {
    if (host.routeReview) throw new Error(`“${host.name}”的跳板配置待核对，请先编辑主机确认连接路径。`)
    if (seen.has(host.id)) throw new Error('跳板机链路存在循环，请检查主机设置。')
    seen.add(host.id)
    if (seen.size > maxChainLength) throw new Error(`跳板机链路最多支持 ${maxChainLength} 层。`)
    if (!host.proxyJumpId) return route
    const next = hosts.find(item => item.id === host.proxyJumpId)
    if (!next) throw new Error(`跳板机“${host.proxyJumpId}”不存在，请重新选择。`)
    route.unshift(next)
    host = next
  }
}

type Hop = Parameters<typeof sameConnectionTarget>[0] & { id: string }

export function sameGateways(expected: Hop[], actual: Host[]) {
  return expected.length === actual.length && expected.every((hop, index) =>
    hop.id === actual[index].id && sameConnectionTarget(hop, actual[index]))
}

export function matchesRoute(target: Host, expected: Host[] | undefined, hosts: Host[]) {
  const current = hosts.find(item => item.id === target.id)
  if (!current || !sameConnectionTarget(current, target)) return false
  try { return sameGateways(expected ?? [], gatewayRoute(current, hosts)) } catch { return false }
}
