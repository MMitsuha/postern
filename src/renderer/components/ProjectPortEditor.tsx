import { Plus, X } from 'lucide-react'
import type { Forward } from '../../shared/api'
import type { Tunnel } from '../../shared/schema'
import { sameRoute } from '../../shared/tunnels'
import { endpoint } from '../preview'
import type { ProjectPort } from '../session-layout'
import { sessionLabel, type Session } from '../types'
import { Button, Field, IconButton } from './ui'
import './project-ports.css'

function liveTargets(session: Session, forwards: Forward[], ports: ProjectPort[], tunnels: Tunnel[]) {
  const targets = new Map<string, ProjectPort>()
  if (session.status !== 'connected') return targets
  const used = new Set(ports.map(endpoint))
  for (const forward of forwards) {
    if (forward.sessionId !== session.id || forward.kind !== 'local') continue
    const host = forward.remoteHost.toLowerCase() === 'localhost' ? '127.0.0.1' : forward.remoteHost
    if (host !== '127.0.0.1' && host !== '::1') continue
    const port = forward.remotePort
    const target: ProjectPort = { host, port, name: `端口 ${port}`, protocol: port === 443 ? 'https' : 'http' }
    const key = endpoint(target)
    if (used.has(key)) continue
    used.add(key)
    const rule = tunnels.find(t => t.hostId === session.host.id && sameRoute(t.route, forward))
    if (rule) target.name = rule.name
    targets.set(forward.id, target)
  }
  return targets
}

export function ProjectPortEditor({
  session, tab, ports, forwards, tunnels, onChange
}: {
  session: Session
  tab: number
  ports: ProjectPort[]
  forwards: Forward[]
  tunnels: Tunnel[]
  onChange: (ports: ProjectPort[]) => void
}) {
  const live = liveTargets(session, forwards, ports, tunnels)
  const title = `标签 ${tab} · ${sessionLabel(session)}`
  return (
    <section className="tool-section project-port-editor" aria-label={title}>
      <strong>{title}</strong>
      {ports.map((item, index) => {
        const patch = (values: Partial<ProjectPort>) =>
          onChange(ports.map((p, i) => i === index ? { ...p, ...values } : p))
        return (
          <div className="project-port-fields" key={index}>
            <Field label="端口名称">
              <input autoFocus={!item.name} value={item.name} maxLength={100} placeholder="例如 前端"
                onChange={e => patch({ name: e.target.value })} />
            </Field>
            <Field label="远程端口">
              <input className="mono" type="number" min={1} max={65535} value={item.port || ''} placeholder="5173"
                onChange={e => patch({ port: Number(e.target.value) })} />
            </Field>
            <Field label="协议">
              <select value={item.protocol} onChange={e => patch({ protocol: e.target.value as ProjectPort['protocol'] })}>
                <option value="http">HTTP</option>
                <option value="https">HTTPS</option>
              </select>
            </Field>
            <Field label="回环地址">
              <select className="mono" value={item.host} onChange={e => patch({ host: e.target.value as ProjectPort['host'] })}>
                <option>127.0.0.1</option>
                <option>::1</option>
              </select>
            </Field>
            <IconButton label={`移除端口 ${item.name || index + 1}`} onClick={() => onChange(ports.filter((_, i) => i !== index))}>
              <X size={15} />
            </IconButton>
          </div>
        )
      })}
      <div className="settings-actions">
        <Button type="button" onClick={() => onChange([...ports, { name: '', port: 0, protocol: 'http', host: '127.0.0.1' }])}>
          <Plus size={15} />添加端口
        </Button>
        {live.size > 0 && (
          <select aria-label="从当前转发添加" value="" onChange={e => {
            const target = live.get(e.target.value)
            if (target) onChange([...ports, target])
          }}>
            <option value="" disabled>从当前转发添加</option>
            {Array.from(live, ([id, target]) => (
              <option key={id} value={id}>{endpoint(target)}</option>
            ))}
          </select>
        )}
      </div>
    </section>
  )
}
