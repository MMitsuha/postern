import { _electron as electron } from 'playwright'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

await mkdir('artifacts', { recursive: true })
const env = { ...process.env, POSTERN_USER_DATA: await mkdtemp(resolve('artifacts/privacy-')) }
delete env.ELECTRON_RUN_AS_NODE
const options = { args: [ ...(env.POSTERN_TEST_NO_SANDBOX ? ['--no-sandbox'] : []), '.' ], env }
const errors = []
let app
async function launch() {
  app = await electron.launch(options)
  const page = await app.firstWindow()
  page.setDefaultTimeout(7000)
  page.on('pageerror', error => errors.push(error.message))
  return page
}
try {
  let page = await launch()
  await page.getByRole('heading', { name: '主机', exact:true }).first().waitFor()
  await page.getByRole('button', { name: '分组设置' }).click()
  await page.getByLabel('分组路径', { exact:true }).fill('团队')
  await page.getByLabel('默认端口').fill('2222')
  await page.getByLabel('默认用户名').fill('ops')
  await page.getByRole('button', { name: '保存分组' }).click()
  await page.locator('dialog[open]').waitFor({state:'hidden'})
  await page.evaluate(async () => {
    const api = window.postern
    const settings = { pin:'fixture-locked', current:'', minutes:5, disable:false, biometric:false }
    await api.configureLock(settings)
    await api.history({host:'fixture',enabled:true,command:'docker ps'})
    await api.lockNow()
  })
  async function unlock() {
    await page.getByText('Postern 已锁定').waitFor()
    assert.equal(await page.evaluate(async () => {
      try { await window.postern.initialize(); return true } catch { return false }
    }),false)
    await page.getByLabel('解锁密码',{exact:true}).fill('fixture-locked')
    await page.getByRole('button',{name:'解锁',exact:true}).click()
    await page.getByText('Postern 已锁定').waitFor({state:'hidden'})
    assert.deepEqual(await page.evaluate(async () => (await window.postern.history({host:'fixture'})).commands),['docker ps'])
  }
  await unlock()
  await app.close()
  page = await launch()
  await unlock()
  const groups = await page.evaluate(async () => (await window.postern.initialize()).workspace.groups)
  assert.deepEqual(groups,[{id:'团队',port:2222,username:'ops'}])
  await page.evaluate(async () => {
    await window.postern.desktopOptions({autoLog:true,shortcuts:{'local-terminal':'Ctrl+Alt+J'}})
  })
  await page.reload()
  await page.getByRole('button',{name:'工作区模板'}).waitFor()
  await page.keyboard.press('Control+Alt+j')
  const terminal=page.locator('.terminal-pane:visible .xterm-helper-textarea')
  await terminal.waitFor()
  await terminal.focus()
  await page.keyboard.type('echo POSTERN_ARCHIVE_SAMPLE')
  await page.keyboard.press('Enter')
  await page.waitForFunction(async()=> (await window.postern.searchArchive('POSTERN_ARCHIVE_SAMPLE')).length>0)
  await page.getByRole('button',{name:'工作区模板'}).click()
  await page.getByLabel('模板名称').fill('demo')
  await page.getByRole('button',{name:'保存当前布局'}).click()
  await page.getByRole('button',{name:'打开',exact:true}).click()
  await page.locator('.session-tab').nth(1).waitFor()
  await page.evaluate(async()=>{const {workspace}=await window.postern.initialize(); await window.postern.saveSettings({...workspace.settings,confirmClose:false})})
  console.log('PASS: customized local terminal shortcut, log search and saved template restore')
  assert.deepEqual(errors,[])
  console.log('PASS: group defaults, protected history and locked IPC before and after restart')
} finally { await app?.close() }
