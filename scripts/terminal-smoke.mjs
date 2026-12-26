import { _electron as electron } from 'playwright'
import { desktopLaunch } from './desktop-launch.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const profile = await mkdtemp(join(tmpdir(), 'postern-terminal-'))
const env = { ...process.env, POSTERN_USER_DATA: profile }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch(desktopLaunch(env))
const errors = []
async function setup(page) {
  page.setDefaultTimeout(7500)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.getByRole('heading', { name: '主机', exact: true }).waitFor()
  await page.evaluate(async () => {
    const api = window.postern
    window.data = []
    api.onSession((event) => window.data.push(event))
    const { workspace } = await api.initialize()
    await api.saveSettings({ ...workspace.settings, confirmClose: false })
  })
}
try {
  const page = await app.firstWindow()
  await setup(page)
  await page.getByRole('button', { name: '选择本地 Shell' }).click()
  const shell = process.platform === 'win32' ? 'PowerShell' : 'Bash'
  await page
    .getByRole('menuitem', { name: process.platform === 'win32' ? /PowerShell/ : /^bash/ })
    .first()
    .click()
  const input = page.locator('.terminal-pane:visible .xterm-helper-textarea')
  await input.waitFor()
  const more = page.getByRole('button', { name: '更多终端操作' })
  await more.click()
  await page.getByRole('menu', { name: '终端操作' }).waitFor()
  await more.click()
  await page.locator('.context-menu').waitFor({ state: 'detached' })
  await more.click()
  await page.getByRole('menuitem', { name: 'Shell 集成', exact: true }).click()
  await page.getByLabel('当前 Shell').selectOption(shell)
  await page.getByRole('button', { name: '在本次会话启用' }).click()
  await page.locator('.shell-info').waitFor()
  await input.focus()
  await page.keyboard.type(process.platform === 'win32' ? 'Write-Output ready' : 'cd /tmp')
  await page.keyboard.press('Enter')
  await page
    .locator('.shell-info')
    .getByText(/退出码 0/)
    .waitFor()
  if (process.platform !== 'win32') await page.locator('.shell-info').getByText('/tmp', { exact: true }).waitFor()
  if (process.platform !== 'win32') {
    await input.focus()
    await page.keyboard.type("echo 'block ready'", { delay: 20 })
    await page.locator('.xterm-rows').getByText(/echo 'block ready'/).first().waitFor()
    await page.keyboard.press('Enter')
    await page.locator('.xterm-rows').getByText('block ready', { exact: true }).first().waitFor()
    await page.getByRole('button', { name: '命令块', exact: true }).click()
    await page.locator('.block-heading').filter({ hasText: "echo 'block ready'" }).click()
    assert.equal((await page.getByLabel('命令输出').innerText()).trim(), 'block ready')
    await page.getByRole('button', { name: '关闭对话框', exact: true }).click()
    await input.focus()
    await page.keyboard.type('sleep 5.2', { delay: 25 })
    await page.keyboard.press('Enter')
    await page.locator('.shell-info').getByText('运行中…').waitFor()
    await page
      .getByText(/任务结束，退出码 0/)
      .first()
      .waitFor()
  }
  await page.keyboard.type('docker logs --ta', { delay: 20 })
  await page.getByRole('option', { name: 'docker logs --tail', exact: true }).waitFor()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Control+c')
  await input.focus()
  await page.keyboard.press('Control+Shift+i')
  await page.getByRole('button', { name: '生成命令', exact: true }).waitFor()
  await page.getByRole('button', { name: '关闭对话框' }).click()
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  console.log('PASS: shell status, working directory, flag completion and terminal AI')
  await page.getByRole('button', { name: '工作区模板' }).click()
  await page.locator('summary').filter({ hasText: '工作目录与启动命令' }).click()
  if (process.platform !== 'win32')
    assert.equal(await page.getByLabel('工作目录', { exact: true }).inputValue(), '/tmp')
  await page.getByLabel('模板名称', { exact: true }).fill('shell launch')
  await page.getByLabel('启动命令', { exact: true }).fill('echo POSTERN_TEMPLATE_READY')
  await page.getByRole('button', { name: '保存当前布局' }).click()
  await page.getByRole('button', { name: '打开', exact: true }).click()
  await page.getByRole('button', { name: '启动终端' }).click()
  await page.getByRole('button', { name: '执行启动配置' }).waitFor()
  assert.equal(await page.evaluate(() => window.data.some((e) => e.data?.includes('POSTERN_TEMPLATE_READY'))), false)
  await page.getByRole('button', { name: '执行启动配置' }).click()
  await page.waitForFunction(() => window.data.some((e) => e.data?.includes('POSTERN_TEMPLATE_READY')))
  console.log('PASS: restored working directory and explicit template command confirmation')
  const first = await page.locator('.session-tab').first().getAttribute('data-motion-key')
  const opened = app.waitForEvent('window')
  await page.getByRole('button', { name: '新建窗口', exact: true }).click()
  const second = await opened
  await setup(second)
  assert.equal(await second.locator('.session-tab').count(), 0)
  const denied = await second.evaluate(async (id) => {
    try {
      await window.postern.disconnect(id)
      return false
    } catch {
      return true
    }
  }, first)
  assert.ok(denied)
  await second.getByRole('button', { name: '本地终端', exact: true }).first().click()
  await second.locator('.terminal-pane:visible .xterm-helper-textarea').waitFor()
  await second.evaluate(() =>
    window.postern.saveHost({
      name: 'test shared host',
      id: 'shared',
      address: 'example.test',
      port: 22,
      username: 'test',
      group: '',
      identityId: '',
      favorite: false,
      note: ''
    })
  )
  await page.getByText('test shared host', { exact: true }).first().waitFor({ state: 'attached' })
  await page.evaluate((id) => window.postern.write(id, 'echo WINDOW_TEST\r'), first)
  await page.waitForFunction(() => window.data.some((e) => e.data?.includes('WINDOW_TEST')))
  assert.equal(await second.evaluate((id) => window.data.some((e) => e.sessionId === id), first), false)
  const closed = second.waitForEvent('close')
  await second.evaluate(() => window.postern.window('close'))
  await closed
  await page.evaluate((id) => window.postern.write(id, 'echo STILL_ACTIVE\r'), first)
  await page.waitForFunction(() => window.data.some((e) => e.data?.includes('STILL_ACTIVE')))
  assert.deepEqual(errors, [])
  console.log('PASS: secondary window has isolated terminal I/O, shared hosts, independent close')
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true })
}
