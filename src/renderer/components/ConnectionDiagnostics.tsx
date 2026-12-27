import { useEffect, useState } from 'react'
import type { ConnectionStage } from '../../shared/connection-diagnostics'
import { Button, Modal } from './ui'
import './connection-diagnostics.css'

const phases = {
  prepare: '检查连接配置', http: 'HTTP 代理', socks5: 'SOCKS5 代理', connect: '建立 SSH 连接',
  verify: '核验主机密钥', authenticate: '身份验证', forward: '转发到下一台主机', terminal: '打开终端', native: '启动系统终端'
}
const states = { active: '进行中', done: '完成', failed: '失败', cancelled: '已取消' }
const elapsed = (ms: number) => ms < 1000 ? ms + ' 毫秒' : (ms / 1000).toFixed(2) + ' 秒'

export function ConnectionDiagnostics({ stages, onClose }: { stages: ConnectionStage[]; onClose: () => void }) {
  const [now, setNow] = useState(Date.now)
  const active = stages.at(-1)?.state === 'active'
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(timer)
  }, [active])
  const durations = stages.map(stage => stage.state === 'active' ? Math.max(0, now - stage.startedAt) : stage.durationMs)
  const total = durations.reduce((sum, value) => sum + value, 0)
  return <Modal title="连接诊断" subtitle={stages.length ? '本次连接用时 ' + elapsed(total) + '，包含等待确认的时间。' : undefined} onClose={onClose}>
    <div className="form-body">
      {stages.length ? <ol className="connection-diagnostics" aria-label="本次连接阶段">
        {stages.map(({ gateway, phase, state }, index) => <li key={index} data-status={state}>
          <span>{gateway ? '跳板机 ' + gateway + ' · ' : ''}{phases[phase]}</span>
          <span>{states[state]}</span>
          <span>{elapsed(durations[index])}</span>
        </li>)}
      </ol> : <p className="field-hint">本次连接暂无阶段记录。</p>}
      <div className="modal-actions"><Button onClick={onClose}>关闭</Button></div>
    </div>
  </Modal>
}
