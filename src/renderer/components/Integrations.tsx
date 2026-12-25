import { useState, useEffect, type ReactNode } from 'react'
import type { Candidate, ModelInput, Peripheral, Provider } from '../../shared/integrations'
import { modelSchema, providerSchema, peripheralSchema } from '../../shared/integrations'
import type { Workspace } from '../../shared/schema'
import type { Session } from '../types'
import { api, errorMessage } from '../api'
import { Button, Field, Modal } from './ui'
import { TeamPanel } from './TeamPanel'
import './integrations.css'

export const toolNames = { ai: 'AI 命令', cloud: '云主机导入', devices: 'Telnet 与串口', team: '团队工作区' }
export type ToolPage = keyof typeof toolNames
export type ToolProps = {
  selection?: string
  workspace: Workspace
  update: (w: Workspace) => void
  active?: Session
  insert: (text: string) => void
  open: (host: Session['host']) => void
}
export function terminalHost(name: string, address: string, port: number): Session['host'] {
  return {
    id: crypto.randomUUID(),
    temporary: true,
    name,
    address,
    port,
    username: '',
    identityId: '',
    favorite: false,
    group: '',
    note: '',
    startupCommand: '',
    agentForward: false,
    proxyJumpId: ''
  }
}
export function Integrations({ initial, close, ...props }: ToolProps & { initial: ToolPage; close: () => void }) {
  const [page, set] = useState(initial)
  return (
    <Modal title="工具与团队" wide onClose={close}>
      <div className="form-body integrations">
        <div className="segmented">
          {(Object.keys(toolNames) as ToolPage[]).map((k) => (
            <button type="button" key={k} className={k === page ? 'active' : ''} onClick={() => set(k)}>
              {toolNames[k]}
            </button>
          ))}
        </div>
        {page === 'ai' ? (
          <Generate {...props} />
        ) : page === 'cloud' ? (
          <Inventory {...props} />
        ) : page === 'devices' ? (
          <Devices {...props} />
        ) : (
          <TeamPanel {...props} />
        )}
      </div>
    </Modal>
  )
}
export function Feedback({ children }: { children: ReactNode }) {
  return children ? (
    <p className="form-error" role="alert">
      {children}
    </p>
  ) : null
}
const configKey = 'postern.model.v1'
function initialModel(): ModelInput {
  const fallback: ModelInput = {
    endpoint: 'http://127.0.0.1:11434/api/chat',
    model: 'qwen3:8b',
    format: 'ollama',
    apiKey: '',
    shell: 'POSIX',
    prompt: ''
  }
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(configKey) ?? '{}'), apiKey: '', prompt: '' }
  } catch {
    return fallback
  }
}
function Generate({ active, insert, selection }: ToolProps) {
  const [analysis,analyze]=useState(!!selection)
  const [selected,editSelection]=useState(selection?.slice(0,4096)??'')
  const [form, set] = useState(initialModel),
    [text, preview] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  async function generate() {
    wait(true)
    fail('')
    preview('')
    try {
      const input = modelSchema.parse({...form,analysis,prompt:analysis?selected:form.prompt})
      const { model, endpoint, format, shell } = input
      const command = await api.generateCommand(input)
      localStorage.setItem(configKey, JSON.stringify({ model, endpoint, format, shell }))
      preview(command)
    } catch (e) {
      fail(errorMessage(e))
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <div className="form-grid">
        <Field label="模型接口">
          <select
            value={form.format}
            onChange={(e) =>
              set({
                ...form,
                apiKey: '',
                format: e.target.value as ModelInput['format'],
                endpoint: e.target.value === 'chat' ? '' : 'http://127.0.0.1:11434/api/chat'
              })
            }
          >
            <option value="ollama">Ollama</option>
            <option value="chat">Chat Completions 兼容接口</option>
          </select>
        </Field>
        <Field label="命令类型">
          <select value={form.shell} onChange={(e) => set({ ...form, shell: e.target.value as ModelInput['shell'] })}>
            <option>POSIX</option>
            <option>PowerShell</option>
          </select>
        </Field>
      </div>
      <Field label="请求地址">
        <input
          value={form.endpoint}
          placeholder="https://example.com/v1/chat/completions"
          onChange={(e) => set({ ...form, endpoint: e.target.value, apiKey: '' })}
        />
      </Field>
      <div className="form-grid">
        <Field label="模型名">
          <input value={form.model} onChange={(e) => set({ ...form, model: e.target.value })} />
        </Field>
        <Field label="API 密钥（本次使用）">
          <input
            type="password"
            autoComplete="off"
            value={form.apiKey}
            onChange={(e) => set({ ...form, apiKey: e.target.value })}
          />
        </Field>
      </div>
      <div className="segmented">
        <button disabled={busy} className={!analysis?'active':''} onClick={()=>{analyze(false);preview('')}}>生成单行命令</button>
        <button disabled={busy} className={analysis?'active':''} onClick={()=>{analyze(true);preview('')}}>分析终端输出</button>
      </div>
      {analysis?<Field label="待分析的文本" hint="最多 4096 字符。请先删去敏感内容，点击分析才会发送到所填接口。">
        <textarea rows={7} className="mono" maxLength={4096} value={selected} onChange={e=>editSelection(e.target.value)}/>
      </Field>:<Field label="想完成什么操作？" hint="只发送填写的需求和命令类型。请勿输入密码、令牌或其他敏感信息。">
        <textarea
          rows={3}
          value={form.prompt}
          onChange={(e) => set({ ...form, prompt: e.target.value })}
          placeholder="列出当前目录占用空间最大的 10 个子目录"
        />
      </Field>}
      <Button
        variant="primary"
        disabled={!(analysis?selected:form.prompt).trim() || !form.model || !form.endpoint}
        busy={busy}
        onClick={() => void generate()}
      >
        {analysis?'发送并分析':'生成命令'}
      </Button>
      <Feedback>{error}</Feedback>
      {analysis&&text&&<pre className="code-block ai-explanation">{text}</pre>}
      {!analysis&&text && (
        <>
          <Field label="命令预览" hint="请先核对命令。插入后由你按回车执行。">
            <input className="mono" value={text} onChange={(e) => preview(e.target.value)} />
          </Field>
          <div className="modal-actions">
            <Button onClick={() => void navigator.clipboard.writeText(text)}>复制</Button>
            <Button disabled={!active || !text.trim()} onClick={() => insert(text)}>
              插入{active?.host.name ?? '当前终端'}
            </Button>
          </div>
        </>
      )}
    </>
  )
}

function Inventory({ update }: ToolProps) {
  const [findings, report] = useState<import('../../shared/integrations').Finding[]>([])
  async function approve(host: string, before: string, after: string) {
    wait(true)
    fail('')
    try {
      update(await api.applyCloud({ host, before, after, provider: providerSchema.parse(form) }))
      report((current) => current.filter((row) => row.host !== host))
    } catch (e) {
      fail(errorMessage(e))
    } finally {
      wait(false)
    }
  }
  const [schedule, setSchedule] = useState<import('../../shared/integrations').ImportState>()
  async function configure(
    value: Provider | import('../../shared/integrations').CloudAction | null | 'check' | 'status'
  ) {
    wait(true)
    fail('')
    try {
      setSchedule(await api.schedule(value))
    } catch (e) {
      fail(errorMessage(e))
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    void configure('status')
  }, [])
  const [form, set] = useState<Provider>({
    provider: 'aliyun',
    region: 'cn-hangzhou',
    accessId: '',
    secret: '',
    token: '',
    username: 'root',
    privateIp: false
  })
  const [rows, show] = useState<Candidate[]>([]),
    [checked, select] = useState<string[]>([]),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [note, status] = useState('')
  function patch(value: Partial<Provider>) {
    set({ ...form, ...value })
    show([])
    report([])
    select([])
    status('')
  }
  async function run(save: boolean) {
    wait(true)
    fail('')
    status('')
    try {
      if (!save) {
        const result = await api.inventory(providerSchema.parse(form))
        const batch = result.rows
        report(result.findings)
        show(batch)
        select(batch.map((r) => r.sourceId))
        status('已找到 ' + batch.length + ' 台有匹配地址的实例。')
      } else {
        const result = await api.importCloud(rows.filter((r) => checked.includes(r.sourceId)))
        update(result.workspace)
        status('新增 ' + result.imported + ' 台，跳过重复 ' + (checked.length - result.imported) + ' 台。')
        show([])
        select([])
        report([])
        set({ ...form, secret: '', token: '' })
      }
    } catch (e) {
      fail(errorMessage(e))
    } finally {
      wait(false)
    }
  }
  const digital = form.provider === 'digitalocean'
  return (
    <>
      <fieldset disabled={busy} className="tool-grid">
        <Field label="账号别名" hint="多个账号请使用不同别名，留空沿用旧版来源。">
          <input value={form.account ?? ''} onChange={(e) => patch({ account: e.target.value })} />
        </Field>
        <Field label="云厂商">
          <select
            value={form.provider}
            onChange={(e) =>
              patch({
                provider: e.target.value as Provider['provider'],
                region: e.target.value === 'aws' ? 'us-east-1' : 'cn-hangzhou',
                accessId: '',
                secret: '',
                token: ''
              })
            }
          >
            <option value="aliyun">阿里云 ECS</option>
            <option value="aws">AWS EC2</option>
            <option value="digitalocean">DigitalOcean</option>
          </select>
        </Field>
        {!digital && (
          <Field label="区域 ID" hint="可用逗号分隔多个区域。">
            <input value={form.region} onChange={(e) => patch({ region: e.target.value })} />
          </Field>
        )}
        {!digital && (
          <Field label="Access Key ID">
            <input value={form.accessId} onChange={(e) => patch({ accessId: e.target.value })} />
          </Field>
        )}
        <Field label={digital ? 'API Token' : 'Access Key Secret'}>
          <input
            type="password"
            autoComplete="off"
            value={form.secret}
            onChange={(e) => patch({ secret: e.target.value })}
          />
        </Field>
        {!digital && (
          <Field label="临时令牌（可选）">
            <input
              type="password"
              autoComplete="off"
              value={form.token}
              onChange={(e) => patch({ token: e.target.value })}
            />
          </Field>
        )}
        <Field label="SSH 用户名">
          <input value={form.username} onChange={(e) => patch({ username: e.target.value })} />
        </Field>
        <label className="check-label">
          <input type="checkbox" checked={form.privateIp} onChange={(e) => patch({ privateIp: e.target.checked })} />
          导入内网地址
        </label>
      </fieldset>
      {schedule?.note && <Feedback>{schedule.note}</Feedback>}
      {schedule?.jobs.map((job) => (
        <div className="tool-section" key={job.id}>
          <strong>{job.label}</strong>
          <small>{job.note || '解锁时每 30 分钟检查一次'}</small>
          {job.findings.map((f) => (
            <div key={f.host} className="tool-row">
              <span>
                {f.name} · {f.status} · {f.before}
                {f.after ? ' → ' + f.after : ''}
              </span>
              {f.after && (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void configure({ op: 'apply', id: job.id, host: f.host, before: f.before, after: f.after! })
                  }
                >
                  核对并更新
                </Button>
              )}
            </div>
          ))}
          <div className="tool-row">
            <Button disabled={busy} onClick={() => void configure({ op: 'check', id: job.id })}>
              立即检查
            </Button>
            <Button disabled={busy} onClick={() => void configure({ op: 'remove', id: job.id })}>
              移除此来源及凭据
            </Button>
          </div>
        </div>
      ))}
      <p className="field-hint">只需列出实例的权限。密钥不写入主机库。地址变化需单独确认，清单缺失不会删除主机。</p>
      <Button busy={busy} disabled={!form.secret || (!digital && !form.accessId)} onClick={() => void run(false)}>
        获取实例
      </Button>
      <Feedback>{error}</Feedback>
      {note && <p role="status">{note}</p>}
      {findings.map((row) => (
        <div key={row.host} className="tool-row">
          <span>
            {row.name} · {row.status} · {row.before}
            {row.after ? ' → ' + row.after : ''}
          </span>
          {row.after && (
            <Button disabled={busy} onClick={() => void approve(row.host, row.before, row.after!)}>
              核对并更新
            </Button>
          )}
        </div>
      ))}
      {(rows.length > 0 || note.startsWith('已找到')) && (
        <>
          <div className="tool-list">
            {rows.map((r) => (
              <label key={r.sourceId} className="check-label">
                <input
                  type="checkbox"
                  checked={checked.includes(r.sourceId)}
                  onChange={(e) =>
                    select(e.target.checked ? [...checked, r.sourceId] : checked.filter((k) => k !== r.sourceId))
                  }
                />
                {r.name} · {r.address} · {r.group}
              </label>
            ))}
          </div>
          <div className="modal-actions">
            <Button disabled={busy} onClick={() => void configure(form)}>
              定时导入全部新实例
            </Button>
            <Button onClick={() => select(checked.length ? [] : rows.map((r) => r.sourceId))}>
              {checked.length ? '清空选择' : '全选'}
            </Button>
            <Button variant="primary" busy={busy} disabled={!checked.length} onClick={() => void run(true)}>
              导入选中的 {checked.length} 台
            </Button>
          </div>
        </>
      )}
    </>
  )
}

function Devices({ open }: ToolProps) {
  const [serial, toggle] = useState(false),
    [ports, list] = useState<string[]>([]),
    [error, fail] = useState('')
  const [net, change] = useState({ kind: 'telnet' as const, address: '', port: 23 })
  const [device, set] = useState<Extract<Peripheral, { kind: 'serial' }>>({
    kind: 'serial',
    path: '',
    baudRate: 115200,
    dataBits: 8,
    stopBits: 1,
    parity: 'none',
    rtscts: false
  })
  async function refresh() {
    try {
      fail('')
      const names = await api.serialPorts()
      list(names)
      set((old) => ({ ...old, path: names.includes(old.path) ? old.path : (names[0] ?? '') }))
    } catch (e) {
      fail(errorMessage(e))
    }
  }
  useEffect(() => {
    if (serial) void refresh()
  }, [serial])
  function connect() {
    const result = peripheralSchema.safeParse(serial ? device : net)
    if (!result.success) {
      fail(result.error.issues[0].message)
      return
    }
    const p = result.data
    const h =
      p.kind === 'telnet'
        ? terminalHost('Telnet · ' + p.address, p.address, p.port)
        : terminalHost('串口 · ' + p.path, p.path, 0)
    open({ ...h, peripheral: p })
  }
  return (
    <>
      <div className="segmented">
        <button className={!serial ? 'active' : ''} onClick={() => toggle(false)}>
          Telnet
        </button>
        <button className={serial ? 'active' : ''} onClick={() => toggle(true)}>
          串口
        </button>
      </div>
      {serial ? (
        <>
          <div className="tool-grid">
            <Field label="串口设备">
              <select value={device.path} onChange={(e) => set({ ...device, path: e.target.value })}>
                {ports.length ? ports.map((p) => <option key={p}>{p}</option>) : <option value="">未检测到串口</option>}
              </select>
            </Field>
            <Field label="波特率">
              <input
                type="number"
                value={device.baudRate}
                onChange={(e) => set({ ...device, baudRate: Number(e.target.value) })}
              />
            </Field>
            <Field label="数据位">
              <select
                value={device.dataBits}
                onChange={(e) => set({ ...device, dataBits: e.target.value === '7' ? 7 : 8 })}
              >
                <option>8</option>
                <option>7</option>
              </select>
            </Field>
            <Field label="停止位">
              <select
                value={device.stopBits}
                onChange={(e) => set({ ...device, stopBits: e.target.value === '1' ? 1 : 2 })}
              >
                <option>1</option>
                <option>2</option>
              </select>
            </Field>
            <Field label="校验">
              <select
                value={device.parity}
                onChange={(e) => set({ ...device, parity: e.target.value as typeof device.parity })}
              >
                <option value="none">无</option>
                <option value="even">偶校验</option>
                <option value="odd">奇校验</option>
              </select>
            </Field>
            <label className="check-label">
              <input
                type="checkbox"
                checked={device.rtscts}
                onChange={(e) => set({ ...device, rtscts: e.target.checked })}
              />
              RTS / CTS 硬件流控
            </label>
          </div>
          <Button onClick={() => void refresh()}>刷新串口</Button>
        </>
      ) : (
        <>
          <div className="tool-grid">
            <Field label="Telnet 地址">
              <input value={net.address} onChange={(e) => change({ ...net, address: e.target.value })} />
            </Field>
            <Field label="端口">
              <input
                type="number"
                min={1}
                max={65535}
                value={net.port}
                onChange={(e) => change({ ...net, port: Number(e.target.value) })}
              />
            </Field>
          </div>
          <p className="form-error">Telnet 明文传输账号、密码和会话内容。请仅在可信的隔离网络中使用。</p>
        </>
      )}
      <p className="field-hint">当前连接是临时会话，关闭标签即释放连接，不保存登录内容。</p>
      <Feedback>{error}</Feedback>
      <Button variant="primary" disabled={serial ? !device.path : !net.address} onClick={connect}>
        {serial ? '打开串口' : '连接 Telnet'}
      </Button>
    </>
  )
}
