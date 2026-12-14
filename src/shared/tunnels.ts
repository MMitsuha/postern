import type { Tunnel, Workspace } from './schema'

export function sameRoute(a: Tunnel['route'], b: Tunnel['route']) {
  switch (a.kind) {
    case 'local': return b.kind === 'local' && a.localPort === b.localPort && a.remoteHost === b.remoteHost && a.remotePort === b.remotePort
    case 'remote': return b.kind === 'remote' && a.bindAddress === b.bindAddress && a.bindPort === b.bindPort &&
      a.targetHost === b.targetHost && a.targetPort === b.targetPort
    case 'dynamic': return b.kind === 'dynamic' && a.localPort === b.localPort
  }
}

export function sameTunnelTarget(a: Tunnel, b: Tunnel) {
  return a.hostId === b.hostId && sameRoute(a.route, b.route)
}

function checkOriginal(current: Tunnel | undefined, original: Tunnel) {
  if (!current || current.id !== original.id || current.name !== original.name ||
      current.favorite !== original.favorite || !sameTunnelTarget(current, original)) {
    throw new Error('隧道规则已更改或删除，请重新核对。')
  }
}

export function editTunnel(workspace: Workspace, draft: Tunnel, original?: Tunnel) {
  if (!workspace.hosts.some(host => host.id === draft.hostId)) throw new Error('所选主机已移除。')
  const rules = workspace.tunnels ?? []
  const current = rules.find(rule => rule.id === draft.id)
  if (original) checkOriginal(current, original)
  else if (current) throw new Error('此隧道已存在。')
  if ((!current || !sameTunnelTarget(current, draft)) && rules.some(rule => sameTunnelTarget(rule, draft))) {
    throw new Error('该主机已有相同的隧道规则。')
  }
  workspace.tunnels = current ? rules.map(rule => rule === current ? draft : rule) : [...rules, draft]
}

export function removeTunnel(workspace: Workspace, original: Tunnel) {
  checkOriginal(workspace.tunnels?.find(rule => rule.id === original.id), original)
  workspace.tunnels = workspace.tunnels!.filter(rule => rule.id !== original.id)
  if (!workspace.tunnels.length) delete workspace.tunnels
}
