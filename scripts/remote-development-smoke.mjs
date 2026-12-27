import assert from 'node:assert/strict'
import { expect } from 'playwright/test'

// Run inside features.mjs so the test exercises the same SSH/SFTP and TCP
// fixtures as the regular file and tunnel workflows. No browser is launched.
export async function checkRemoteDevelopment({ app, page, client, echoPort, echoThrough, until, fileSystem }) {
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const pane = page.locator('.terminal-cell.is-active .terminal-pane')
  const terminal = pane.locator('.xterm-rows')
  const dialog = page.getByRole('dialog')
  const sessionId = await page.locator('.session-tab.active').getAttribute('data-motion-key')
  const original = page.locator(`.session-tab[data-motion-key="${sessionId}"]`)
  const closeDialog = async name => {
    await button(name, dialog).click()
    // A closing dialog becomes inert before the underlying pane can accept a drag.
    await page.locator('dialog[open]').waitFor({ state: 'detached' })
  }
  const closeSession = async () => {
    const id = await page.locator('.session-tab.active').getAttribute('data-motion-key')
    await page.locator('.session-tab.active .icon-btn').click()
    await button('关闭连接', dialog).click()
    await page.locator(`.session-tab[data-motion-key="${id}"]`).waitFor({ state: 'detached' })
    await page.locator('dialog[open]').waitFor({ state: 'detached' })
  }
  const shot = name => page.screenshot({ path: `artifacts/features-${name}.png`, scale: 'css', animations: 'disabled' })
  async function terminalMenu(name) {
    await button('更多终端操作', pane).click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  async function directoryMenu(name) {
    await button('目录工具').click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  async function clickLink(text, source = pane) {
    await source.evaluate(element => Promise.all(element.getAnimations().map(a => a.finished.catch(() => {}))))
    const row = source.locator('.xterm-rows > div').filter({ hasText: text }).first()
    await row.waitFor()
    // xterm uses a cell grid. Select a glyph inside the link, not the center of a row.
    const pointAtLink = () => row.evaluate((element, text) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      let offset = element.textContent.indexOf(text) + 3
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (offset >= node.length) { offset -= node.length; continue }
        const range = document.createRange()
        range.setStart(node, offset)
        range.setEnd(node, offset + 1)
        const rect = range.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      }
    }, text)
    // Refitting a restored pane can invalidate both the cell coordinates and
    // xterm's current hover. Reacquire the glyph before the single real click.
    let point
    await expect.poll(async () => {
      point = await pointAtLink()
      if (!point) return false
      await page.mouse.move(point.x + 18, point.y)
      await page.mouse.move(point.x, point.y)
      return source.locator('.xterm-cursor-pointer').isVisible()
    }, { timeout: 15000 }).toBe(true)
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.down(modifier)
    try { await page.mouse.click(point.x, point.y) } finally { await page.keyboard.up(modifier) }
  }

  const prompt = '\x1b]7;file://test/\x07\x1b]133;A\x07dev$ \x1b]133;B\x07'
  client.completeTest = true
  client.terminal.write('\r\n' + prompt)
  await pane.locator('.shell-directory').waitFor()
  await terminalMenu('连接诊断')
  await dialog.getByText('核验主机密钥').waitFor()
  await dialog.getByText('身份验证').waitFor()
  await shot('connection-stages')
  await closeDialog('关闭')
  await terminalMenu('输出提醒')
  await dialog.getByLabel('提醒条件').selectOption('regex')
  await dialog.locator('.watch-pattern').fill('app[.]ts:[0-9]+')
  await closeDialog('开启提醒')
  await pane.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('npm run check')
  await terminal.getByText(/npm run check/).first().waitFor()
  await page.keyboard.press('Enter')
  await until(() => client.typed.includes('npm run check\r'))
  const url = `http://localhost:${echoPort}/report?tab=js#test`
  client.terminal.write(`\r\n\x1b]133;C\x07错误 src/app.ts:2:4\r\n\x1b[36m${url}\x1b[0m\r\n\x1b]133;D;1\x07${prompt}`)
  await pane.locator('.shell-info').getByText(/退出码 1/).waitFor()
  await page.getByText(/检测到匹配的输出/).waitFor()
  await button('预览端口', pane).getByText('1').waitFor()
  assert.equal(await page.locator('.statusbar-pill.live').count(), 0)
  await button('命令块', pane).click()
  await button('定位失败命令', dialog).click()
  await dialog.locator('pre').filter({ hasText: 'src/app.ts:2:4' }).waitFor()
  await shot('command-blocks')
  await button('保存为片段', dialog).click()
  assert.equal(await dialog.getByLabel('命令', { exact: true }).inputValue(), 'npm run check')
  await closeDialog('取消')
  console.log('PASS: real shell markers, failed block navigation, output and snippet draft')

  await terminalMenu('终端标记')
  await dialog.getByLabel('标记名称').fill('第一次检查')
  await button('添加标记', dialog).click()
  await button('跳转到 第一次检查', dialog).waitFor()
  await closeDialog('关闭对话框')
  await pane.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('npm run check')
  await pane.locator('.xterm-rows > div').filter({ hasText: 'dev$ npm run check' }).nth(1).waitFor()
  await page.keyboard.press('Enter')
  await until(() => client.typed.split('npm run check\r').length === 3)
  client.terminal.write(`\r\n\x1b]133;C\x07second check passed\r\n\x1b]133;D;0\x07${prompt}`)
  await pane.locator('.shell-info').getByText(/退出码 0/).waitFor()
  await terminal.getByText(/second check passed/).first().waitFor()
  await button('命令块', pane).click()
  await button('对比输出', dialog).click()
  await dialog.locator('.block-remove').filter({ hasText: 'app.ts:2:4' }).waitFor()
  await dialog.locator('.block-add').filter({ hasText: 'second check passed' }).waitFor()
  await shot('output-diff')
  await closeDialog('关闭对话框')
  console.log('PASS: regex worker, temporary mark and two real command outputs')

  await app.evaluate(({ shell }) => {
    globalThis.previewLinks = []
    globalThis.previousOpen = shell.openExternal
    shell.openExternal = async url => { globalThis.previewLinks.push(url) }
  })
  try {
    await clickLink(url)
    await button('转发并打开', dialog).waitFor()
    assert.deepEqual(await app.evaluate(() => globalThis.previewLinks), [])
    await dialog.getByRole('checkbox').check()
    await closeDialog('转发并打开')
    await page.locator('.statusbar-pill.live').filter({ hasText: '1 条活动隧道' }).waitFor()
    await clickLink(url)
    await button('预览端口', pane).click()
    const address = new URL(await dialog.locator('.preview-address').innerText())
    assert.equal(address.hostname, '127.0.0.1')
    assert.notEqual(Number(address.port), echoPort)
    assert.equal(await echoThrough(Number(address.port)), 'tunnel-payload')
    const wanted = `${address.origin}/report?tab=js#test`
    assert.deepEqual(await app.evaluate(() => globalThis.previewLinks), [wanted, wanted])
    await shot('preview-ports')
    await button('发送到手机', dialog).click()
    await dialog.getByLabel('邀请有效期').selectOption('5')
    assert.ok(!(await dialog.innerText()).includes('tab=js'))
    await button('取消', dialog).click()
    await closeDialog('完成')
    const another = app.waitForEvent('window')
    await button('新建窗口').click()
    const other = await another
    await other.getByRole('heading', { name: '主机', exact: true }).waitFor()
    await assert.rejects(other.evaluate(({ id, port }) =>
      window.postern.startPreview(id, '127.0.0.1', port), { id: sessionId, port: echoPort }), /其他窗口/)
    const closed = other.waitForEvent('close')
    await other.evaluate(() => window.postern.window('close'))
    await closed
    console.log('PASS: loopback preview confirmation, collision, reused listener, URL suffix and window isolation')
  } finally {
    await app.evaluate(({ shell }) => {
      shell.openExternal = globalThis.previousOpen
      delete globalThis.previousOpen
      delete globalThis.previewLinks
    })
  }

  await button('工作区模板').click()
  await dialog.getByLabel('模板名称', { exact: true }).fill('开发调试')
  await dialog.locator('summary').filter({ hasText: '项目端口' }).click()
  await dialog.getByLabel('从当前转发添加').selectOption({ index: 1 })
  await dialog.getByLabel('端口名称', { exact: true }).fill('开发服务')
  await button('保存当前布局', dialog).click()
  await button('打开', dialog).waitFor()
  assert.ok(!(await page.evaluate(() => localStorage.getItem('postern.templates.v1'))).includes('tab=js'))
  await shot('project-ports')
  await closeDialog('关闭对话框')
  await page.getByRole('link', { name: '端口转发', exact: true }).click()
  await button('停止').click()
  await page.locator('.statusbar-pill.live').waitFor({ state: 'detached' })
  await original.click()
  await button('预览端口', pane).click()
  await button('启动', dialog).waitFor()
  await closeDialog('完成')

  await button('工作区模板').click()
  await button('打开', dialog).click()
  await button('重新连接', pane).click()
  await pane.locator('.status-dot.online').waitFor()
  await button('预览端口', pane).click()
  await dialog.getByText('开发服务', { exact: true }).waitFor()
  assert.equal(await page.locator('.statusbar-pill.live').count(), 0)
  await button('启动模板端口', dialog).click()
  await dialog.locator('.preview-address').waitFor()
  await closeDialog('完成')
  await closeSession()
  await page.locator('.statusbar-pill.live').waitFor({ state: 'detached' })
  await original.click()
  console.log('PASS: manual stop shared between pages, named template round-trip, explicit start, close cleanup')

  await clickLink('src/app.ts:2:4')
  const editor = dialog.getByLabel('远程文件内容')
  await editor.waitFor()
  assert.equal(await editor.evaluate(el => el.selectionStart), 'first\nabc'.length)
  await shot('file-link')
  await closeDialog('取消')
  await page.locator('.file-table tr').filter({ hasText: 'app.ts' }).click()
  await button('预览文件').click()
  await dialog.getByLabel('搜索当前块').fill('abcde')
  await dialog.locator('pre mark').filter({ hasText: 'abcde' }).waitFor()
  await button('搜索整个文件', dialog).click()
  await button('仅当前块', dialog).waitFor()
  await dialog.locator('pre mark').filter({ hasText: 'abcde' }).waitFor()
  await button('跟随末尾', dialog).click()
  await button('暂停跟随', dialog).click()
  await closeDialog('关闭对话框')
  await directoryMenu('搜索与替换')
  await dialog.getByLabel('文本内容', {exact:true}).fill('abcde')
  await button('搜索目录', dialog).click()
  await dialog.getByLabel('替换为').fill('updated')
  await button('预览替换', dialog).click()
  await dialog.getByLabel('选择 app.ts').check()
  await shot('search-review')
  await button('替换所选', dialog).click()
  assert.equal(fileSystem.get('/src/app.ts').toString(), 'first\nabcde\nlast')
  await button('确认替换', dialog).click()
  await dialog.getByText(/已替换 1 个/).waitFor()
  assert.equal(fileSystem.get('/src/app.ts').toString(), 'first\nupdated\nlast')
  await closeDialog('关闭')
  console.log('PASS: real SSH diagnostics, whole-file search, replacement preview and version-checked write')
  const updatedFile = page.locator('.file-table tr').filter({ hasText: 'app.ts' })
  // Replacement refreshes the listing asynchronously. Do not start dragging
  // from the previous version while the row is being refreshed.
  await expect(updatedFile.locator('.file-col-size')).toHaveText('18 B')
  await updatedFile.dragTo(original)
  await until(() => client.typed.endsWith("'/src/app.ts'"))
  await pane.locator('.shell-directory').click()
  await button('src').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '在此目录打开分屏' }).click()
  await pane.locator('.launch-review code').filter({ hasText: '/src' }).waitFor()
  assert.equal(await page.locator('.terminal-pane:visible').count(), 2)
  await button('跳过', pane).click()
  await terminalMenu('合并终端日志')
  assert.equal(await dialog.getByRole('checkbox').count(), 2)
  await dialog.getByRole('checkbox').first().check()
  await dialog.getByRole('checkbox').last().check()
  await dialog.getByText('正在接收 2 个终端的输出').waitFor()
  client.terminal.write('\r\nlog from connected SSH host\r\n')
  await dialog.getByText('log from connected SSH host').waitFor()
  await closeDialog('关闭')
  await terminalMenu('搜索所有终端')
  await dialog.getByLabel('搜索所有终端', { exact: true }).fill('second check passed')
  await dialog.getByRole('option').filter({ hasText: 'second check passed' }).click()
  await page.locator('dialog[open]').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.session-tab.active').getAttribute('data-motion-key'), sessionId)
  await terminalMenu('终端标记')
  await button('跳转到 第一次检查', dialog).click()
  await page.locator('dialog[open]').waitFor({ state: 'detached' })
  await page.locator('.session-tab').last().click()
  console.log('PASS: read-only file range, search into a different pane, jump to saved position')
  // Clicking the unfocused pane must open the source session's file.
  await clickLink('src/app.ts:2:4', page.locator('.terminal-cell:not(.is-active) .terminal-pane:visible'))
  await editor.waitFor()
  assert.equal(await editor.inputValue(), 'first\nupdated\nlast')
  await closeDialog('取消')
  assert.equal(await page.getByRole('combobox', { name: '选择工具使用的会话' }).inputValue(), sessionId)
  await button('跨主机对比').click()
  await dialog.getByLabel('对比文件路径').fill('/readme.txt')
  await button('开始对比', dialog).click()
  await dialog.getByText(/feature readme/).first().waitFor()
  await shot('compare-hosts')
  await closeDialog('关闭')
  await button('删除').click()
  await button('移到回收站…', dialog).click()
  await button('确认移入', dialog).click()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await until(() => !fileSystem.has('/src/app.ts'))
  await directoryMenu('远程回收站')
  await button('恢复 app.ts', dialog).click()
  await button('确认恢复', dialog).click()
  await until(() => fileSystem.has('/src/app.ts'))
  assert.equal(fileSystem.get('/src/app.ts').toString(), 'first\nupdated\nlast')
  await closeDialog('关闭')
  console.log('PASS: merged output, cross-host text comparison and recoverable file removal')
  await page.locator('.session-tab').last().click()
  await closeSession()
  await original.click()
  await button('更多终端操作', pane).click()
  await page.getByRole('menuitem', { name: '清空终端', exact: true }).click()
  await button('命令块', pane).click()
  await dialog.getByText('还没有命令块').waitFor()
  await closeDialog('关闭对话框')
  console.log('PASS: file link opens at line/column, scoped drag insertion, directory split and clear')
}
