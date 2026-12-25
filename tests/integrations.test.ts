import { expect, it, afterEach, vi } from 'vitest'
import { generateCommand, inventory, importCandidates } from '../electron/integrations'
import { Telnet } from '../electron/peripherals'
import { createWorkspace } from '../src/shared/defaults'
import { providerSchema, modelSchema } from '../src/shared/integrations'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { AutoImport } from '../electron/auto-import'
import type { Store } from '../electron/store'

vi.mock('electron', () => ({
  safeStorage: {
    encryptStringAsync: async (text: string) => Buffer.from(text.split('').reverse().join('')),
    decryptStringAsync: async (bytes: Buffer) => ({ result: bytes.toString().split('').reverse().join('') })
  }
}))
afterEach(() => vi.unstubAllGlobals())

it('only asks for a command and rejects multiple lines or control characters', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ message: { content: 'pwd' } }))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'one\ntwo' } }] }))
  vi.stubGlobal('fetch', fetch)
  const input = modelSchema.parse({
    format: 'ollama',
    endpoint: 'http://127.0.0.1:11434',
    model: 'test',
    shell: 'POSIX',
    apiKey: '',
    prompt: 'where'
  })
  expect(await generateCommand(input)).toBe('pwd')
  expect(fetch.mock.calls[0][0]).toBe('http://127.0.0.1:11434/api/chat')
  await expect(generateCommand({ ...input, endpoint: 'http://provider.test' })).rejects.toThrow()
  await expect(generateCommand({ ...input, format: 'chat' })).rejects.toThrow('单行')
})
const cloud = providerSchema.parse({
  provider: 'aws',
  accessId: 'access',
  secret: 'fixture-only',
  region: 'us-west-2',
  token: '',
  privateIp: false,
  username: 'tester'
})
it('reads AWS EC2 XML, signs requests and keeps existing host settings', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(
        '<DescribeInstancesResponse><reservationSet><item><instancesSet><item><instanceId>i-1</instanceId><ipAddress>192.0.2.1</ipAddress><tagSet><item><key>Name</key><value>web</value></item></tagSet></item></instancesSet></item></reservationSet></DescribeInstancesResponse>'
      )
    )
  vi.stubGlobal('fetch', fetch)
  const rows = await inventory(cloud)
  expect(rows[0]).toMatchObject({ name: 'web', address: '192.0.2.1' })
  expect(fetch.mock.calls[0][1].headers.Authorization).toContain('AWS4-HMAC-SHA256')
  const workspace = createWorkspace()
  expect(importCandidates(workspace, rows)).toBe(1)
  expect(importCandidates(workspace, [{ ...rows[0], address: '192.0.2.2' }])).toBe(0)
  expect(workspace.hosts[0].address).toBe('192.0.2.1')
})
it('requests ECS pages with signed headers and selects only private IPs', async () => {
  const fetch = vi.fn().mockImplementation(async () =>
    Response.json({
      TotalCount: 1,
      Instances: {
        Instance: [
          { InstanceId: 'i-a', InstanceName: 'app', VpcAttributes: { PrivateIpAddress: { IpAddress: ['10.0.0.2'] } } }
        ]
      }
    })
  )
  vi.stubGlobal('fetch', fetch)
  expect((await inventory({ ...cloud, provider: 'aliyun', region: 'cn-hangzhou', privateIp: true }))[0].address).toBe(
    '10.0.0.2'
  )
  expect(fetch.mock.calls[0][1].headers.Authorization).toContain('ACS3-HMAC-SHA256')
})
it('persists the automatic source, respects lock and does not recreate manually deleted instances', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'postern-provider-'))
  try {
    const path = join(dir, 'inventory')
    const workspace = createWorkspace()
    const store = {
      workspace,
      secureStorage: true,
      syncStatus: () => ({ endpoint: '' }),
      transaction: async (f: () => void) => f()
    } as unknown as Store
    let unlocked = false
    const newJob = () =>
      new AutoImport(
        path,
        store,
        () => unlocked,
        () => {}
      )
    const job = newJob()
    await job.configure({ ...cloud, provider: 'digitalocean' })
    expect(await readFile(path, 'utf8')).not.toContain(cloud.secret)
    const mock = vi.fn().mockImplementation(async () =>
      Response.json({
        droplets: [{ id: 1, name: 'cloud', networks: { v4: [{ type: 'public', ip_address: '192.0.2.3' }] } }]
      })
    )
    vi.stubGlobal('fetch', mock)
    await job.tick(true)
    expect(mock).not.toHaveBeenCalled()
    unlocked = true
    await job.tick(true)
    expect(workspace.hosts).toHaveLength(1)
    workspace.hosts = []
    const next = newJob()
    await next.load()
    await next.tick(true)
    expect(workspace.hosts).toHaveLength(0)
    await next.configure(null)
    expect(next.state().enabled).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
it('separates regions and accounts, confirms a changed IP and flags missing instances', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'postern-multi-'))
  try {
    const workspace = createWorkspace()
    const store = {
      workspace,
      secureStorage: true,
      syncStatus: () => ({ endpoint: '' }),
      transaction: async (f: () => void) => f()
    } as unknown as Store
    const jobs = new AutoImport(
      join(dir, 'list'),
      store,
      () => true,
      () => {}
    )
    const cfg = { ...cloud, provider: 'aliyun' as const, region: 'cn-a,cn-b', account: 'dev' }
    await jobs.configure(cfg)
    await jobs.configure({ ...cfg, account: 'ops', region: 'cn-c' })
    let ip = '192.0.2.1'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          TotalCount: 1,
          Instances: {
            Instance: ip
              ? [{ InstanceId: 'vm', InstanceName: 'unit', Status: 'Running', PublicIpAddress: { IpAddress: [ip] } }]
              : []
          }
        })
      )
    )
    const state = await jobs.tick(true)
    expect(state.jobs.length).toBe(3)
    const id = state.jobs[0].id
    ip = '192.0.2.2'
    const [change] = (await jobs.tick(true, id)).jobs[0].findings
    expect((await jobs.preview(cfg)).findings[0]).toEqual(change)
    expect(workspace.hosts[0].address).toBe('192.0.2.1')
    await jobs.action({ op: 'apply', id, host: change.host, before: change.before, after: ip })
    expect(workspace.hosts[0].address).toBe(ip)
    ip = ''
    expect((await jobs.tick(true, id)).jobs[0].findings[0].status).toContain('未找到')
    expect(workspace.hosts[0].address).toBe('192.0.2.2')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
it('negotiates fragmented Telnet options and escapes window size bytes', () => {
  const sent: Buffer[] = []
  const telnet = new Telnet((b) => sent.push(b), 255, 24)
  telnet.decode(Buffer.from([255, 253]))
  expect(telnet.decode(Buffer.from([31, 65, 255, 255]))).toEqual(Buffer.from([65, 255]))
  expect(sent[1]).toEqual(Buffer.from([255, 250, 31, 0, 255, 255, 0, 24, 255, 240]))
  expect(telnet.input('pwd\r').toString()).toBe('pwd\r\n')
})
