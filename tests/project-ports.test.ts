import { expect, it } from 'vitest'
import { captureLayout, restoreLayout, type ProjectPort } from '../src/renderer/session-layout'
import { localHost, type Session } from '../src/renderer/types'
import { hostSchema } from '../src/shared/schema'

const host = hostSchema.parse({
  id: 'ssh', name: '开发机', address: 'dev.example', port: 22, username: 'dev', identityId: '',
  group: '', note: '', favorite: false
})
const first: Session = { id: 'web', host, status: 'connected' }
const second: Session = { ...first, id: 'api' }
const web: ProjectPort = { name: '前端', port: 5173, protocol: 'http', host: '127.0.0.1' }
const api: ProjectPort = { name: '接口', port: 443, protocol: 'https', host: '::1' }
const launch = { cwd: '/srv/web', command: 'npm run dev', shell: 'Bash' as const }

it('keeps project ports and launches on the selected tabs only in a named template', async () => {
  const text = await captureLayout([first, second], [host], 'api', null, { web: launch }, {
    web: [{ ...web, name: ' 前端 ' }, api], api: [{ ...web, name: '文档' }]
  })
  const restored = await restoreLayout(text, [host])
  expect(restored.sessions[0].projectPorts?.[0].port).toBe(5173)
  expect(restored.sessions[0]).toMatchObject({ status: 'restored', launch, projectPorts: [web, api] })
  expect(restored.sessions[1]).toMatchObject({ status: 'restored', projectPorts: [{ ...web, name: '文档' }] })
  expect(restored.sessions[1].launch).toBeUndefined()
  expect(restored.active).toBe(restored.sessions[1].id)
  const restart = await captureLayout(restored.sessions, [host], restored.active!, null)
  expect(restart).not.toMatch(/projectPorts|5173|前端|launch|npm run dev/)
  expect((await restoreLayout(restart, [host])).sessions[0].projectPorts).toBeUndefined()
})

it('opens both legacy layout formats without adding project actions', async () => {
  const text = await captureLayout([first], [host], first.id, null, { web: launch })
  for (const version of [1, 2]) {
    const legacy = JSON.stringify({ ...JSON.parse(text!), version })
    const { sessions } = await restoreLayout(legacy, [host])
    expect(sessions[0]).toMatchObject({ status: 'restored', launch })
    expect(sessions[0].projectPorts).toBeUndefined()
  }
})

it('rejects invalid endpoints, blank labels and URL payloads on save and restore', async () => {
  const layout = JSON.parse((await captureLayout([first], [host], first.id, null))!)
  for (const patch of [
    { port: 0 }, { port: 65536 }, { port: 1.5 }, { name: '   ' }, { name: 'foo\nbar' },
    { protocol: 'ftp' }, { host: '10.0.0.1' }, { url: 'http://localhost:5173/?private' }
  ]) {
    const projectPorts = [{ ...web, ...patch }] as ProjectPort[]
    await expect(captureLayout([first], [host], first.id, null, {}, { web: projectPorts })).rejects.toThrow()
    layout.tabs[0].projectPorts = projectPorts
    expect((await restoreLayout(JSON.stringify(layout), [host])).sessions).toEqual([])
  }
})

it('checks duplicates by loopback address and port within each tab, independently of label and protocol', async () => {
  const text = await captureLayout([first], [host], first.id, null, {}, { web: [web, { ...api, port: 5173 }] })
  expect((await restoreLayout(text, [host])).sessions[0].projectPorts).toHaveLength(2)
  const duplicate: ProjectPort = { ...web, name: '其他', protocol: 'https' }
  await expect(captureLayout([first], [host], first.id, null, {}, { web: [web, duplicate] })).rejects.toThrow(/重复/)
  const layout = JSON.parse(text!)
  layout.tabs[0].projectPorts = [web, duplicate]
  expect((await restoreLayout(JSON.stringify(layout), [host])).sessions).toEqual([])
})

it('does not emit a template larger than the layout reader accepts', async () => {
  const ports = Array.from({ length: 250 }, (_, i) => ({ ...web, name: 'a'.repeat(100), port: i + 1 }))
  await expect(captureLayout([first], [host], first.id, null, {}, { web: ports })).rejects.toThrow(/模板过大/)
})

it('rejects ports on unsupported tabs and changed routes instead of attaching them to another tab', async () => {
  const profile = { id: 'bash' as const, label: 'Bash' }
  const unsupported: Session[] = [
    { ...first, host: localHost(profile) }, { ...first, tool: 'files' }, { ...first, tool: 'forwards' },
    { ...first, host: { ...host, transport: 'mosh' } }, { ...first, host: { ...host, temporary: true } }
  ]
  for (const tab of unsupported) {
    await expect(captureLayout([tab], [tab.host], tab.id, null, {}, { web: [web] })).rejects.toThrow()
    const text = await captureLayout([tab], [tab.host], tab.id, null)
    if (!text) continue
    const layout = JSON.parse(text)
    layout.tabs[0].projectPorts = [web]
    expect((await restoreLayout(JSON.stringify(layout), [tab.host], [profile])).sessions).toEqual([])
  }
  const moved = { ...host, address: 'new.example' }
  await expect(captureLayout([first], [moved], first.id, null, {}, { web: [web] })).rejects.toThrow()
  const saved = await captureLayout([first], [host], first.id, null, {}, { web: [web] })
  expect((await restoreLayout(saved, [moved])).sessions).toEqual([])
})
