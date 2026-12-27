import { desktopLaunch } from './desktop-launch.mjs'
import { _electron as electron } from 'playwright'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

await mkdir('artifacts', { recursive: true })
const env = { ...process.env, POSTERN_USER_DATA: await mkdtemp(resolve('artifacts/motion-')) }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch(desktopLaunch(env))
const errors = []
try {
  const page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.getByRole('heading', { name: '主机', exact: true, level: 1 }).waitFor()
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const settle = () => page.evaluate(() => Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished.catch(() => {}))))
  const animationNames = locator => locator.evaluate(element => element.getAnimations().map(animation => animation.animationName ?? animation.transitionProperty ?? 'layout'))
  await settle()

  const add = page.getByRole('button', { name: '添加主机', exact: true }), modal = page.locator('dialog.modal')
  await add.click()
  assert.ok((await animationNames(modal)).includes('dialog-enter'))
  await settle()
  await modal.getByRole('button', { name: '取消', exact: true }).click()
  await frame()
  assert.equal(await modal.getAttribute('data-state'), 'closed')
  assert.equal(await modal.evaluate(element => element.inert), true)
  assert.ok((await animationNames(modal)).includes('dialog-exit'))
  await modal.waitFor({ state: 'detached' })
  assert.equal(await add.evaluate(element => element === document.activeElement), true, 'Closing a dialog restores its invoking control')
  // Reopen during exit, then wait beyond the stale removal deadline.
  await add.click()
  await settle()
  await modal.getByRole('button', { name: '取消', exact: true }).click()
  await add.evaluate(element => element.click())
  await settle()
  await page.waitForTimeout(180)
  assert.equal(await modal.count(), 1)
  assert.equal(await modal.getAttribute('data-state'), 'open')
  assert.equal(await modal.evaluate(element => element.contains(document.activeElement) && !element.inert), true)
  await page.keyboard.press('Escape')
  await modal.waitFor({ state: 'detached' })
  console.log('PASS: dialog entrance, inert exit, focus return and interrupted close/reopen')

  const sidebar = page.locator('.sidebar-slot'), originalWidth = (await sidebar.boundingBox()).width
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
  await frame()
  const collapsingWidth = (await sidebar.boundingBox()).width
  assert.ok(collapsingWidth > 0 && collapsingWidth < originalWidth)
  assert.equal(await sidebar.evaluate(element => element.inert), true)
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click()
  await settle()
  assert.ok(Math.abs((await sidebar.boundingBox()).width - originalWidth) < 1)
  assert.equal(await sidebar.evaluate(element => element.inert), false)
  console.log('PASS: sidebar width animates and reverses cleanly during rapid toggles')

  // Fixtures stay in the isolated profile, never in the user's workspace.
  await page.evaluate(async () => {
    for (const name of ['Zeta', 'Alpha', 'Middle']) await window.postern.saveHost({
      id: crypto.randomUUID(), name: `Motion ${name}`, address: '127.0.0.1', port: 2222,
      username: 'tester', group: 'Motion checks', identityId: '', note: '', favorite: false
    })
  })
  await page.reload()
  await page.getByRole('heading', { name: '主机', exact: true, level: 1 }).waitFor()
  await settle()
  for (const name of ['偏好设置', '主机']) {
    await page.getByRole('link', { name, exact: true }).click()
    const panel = page.locator('.page-panel:not([hidden])')
    const entrances = await panel.evaluate(element => element.getAnimations({ subtree: true })
      .map(animation => animation.animationName).filter(name => name?.endsWith('-enter')))
    assert.deepEqual(entrances, ['page-enter'], `${name} enters once, without replaying every row or field`)
    await settle()
  }
  console.log('PASS: page changes animate a single surface regardless of row and form counts')

  const group = page.locator('.host-group-label'), contents = page.locator('.host-group-content')
  const expandedHeight = (await contents.boundingBox()).height
  await group.click()
  await frame()
  const collapsingHeight = (await contents.boundingBox()).height
  assert.ok(collapsingHeight > 0 && collapsingHeight < expandedHeight)
  assert.equal(await group.getAttribute('aria-expanded'), 'false')
  await settle()
  assert.ok((await contents.boundingBox()).height < 1)
  assert.equal(await page.getByRole('button', { name: '连接 Motion Zeta', exact: true }).count(), 1, 'Collapsed tree controls leave the accessibility tree; the table action remains')
  await group.click()
  await settle()
  assert.ok(Math.abs((await contents.boundingBox()).height - expandedHeight) < 1)

  await page.getByRole('button', { name: '主机名称', exact: true }).click()
  await frame()
  const moves = await page.locator('.host-table tbody').evaluate(element => element.getAnimations({ subtree: true }).filter(a => a.effect.getKeyframes().some(frame => frame.translate && frame.translate !== '0px')).length)
  assert.ok(moves > 0, 'Sorting interpolates the positions of existing rows')
  await settle()
  assert.equal(await page.locator('.host-table tbody tr').first().locator('.host-name').innerText(), 'Motion Alpha')
  console.log('PASS: host-group expansion, collapsed accessibility and animated row reordering')

  const host = page.locator('.tree-host').filter({ hasText: 'Motion Alpha' }), trigger = host.locator('.tree-host-main')
  await host.click({ button: 'right' })
  const menu = page.locator('.context-menu')
  assert.ok((await animationNames(menu)).includes('menu-enter'))
  await settle()
  await page.keyboard.press('Escape')
  await frame()
  assert.equal(await menu.getAttribute('data-state'), 'closed')
  assert.ok((await animationNames(menu)).includes('menu-exit'))
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true)
  await menu.waitFor({ state: 'detached' })
  await trigger.press('Shift+F10')
  await page.getByRole('menuitem', { name: '编辑主机', exact: true }).click()
  await modal.getByLabel('备注（可选）', { exact: true }).fill('Motion verified')
  await modal.getByRole('button', { name: '保存主机', exact: true }).click()
  const toast = page.locator('.toast')
  await toast.waitFor()
  assert.ok((await animationNames(toast)).includes('toast-enter'))
  await modal.waitFor({ state: 'detached' })
  await settle()
  await toast.getByRole('button', { name: '关闭提示', exact: true }).click()
  await frame()
  assert.ok((await animationNames(toast)).includes('toast-exit'))
  await toast.waitFor({ state: 'detached' })
  console.log('PASS: context menu entry/exit, keyboard focus, action handoff and toast exit')

  await host.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '删除主机', exact: true }).click()
  await modal.getByRole('button', { name: '移除主机', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('.host-table tbody tr').length === 2)
  assert.ok(await page.locator('.host-table tbody').evaluate(element => element.getAnimations({ subtree: true }).some(a => a.effect.getKeyframes().some(frame => frame.translate && frame.translate !== '0px'))), 'Remaining rows move into the removed row position')
  await modal.waitFor({ state: 'detached' })
  await settle()
  assert.equal(await page.locator('.host-table tbody tr').first().locator('.host-name').innerText(), 'Motion Middle')
  console.log('PASS: deleting a host animates the remaining rows without retaining deleted controls')


  await page.getByRole('link', { name: '偏好设置', exact: true }).click()
  await settle()
  const toggle = page.getByRole('checkbox', { name: /关闭连接前确认/ })
  const originalChecked = await toggle.isChecked()
  await toggle.click()
  assert.equal(await toggle.isChecked(), !originalChecked)
  await settle()
  await page.screenshot({ path: 'artifacts/motion-settings.png', scale: 'css' })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('link', { name: '主机', exact: true }).click()
  await frame()
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0)
  await group.click()
  await frame()
  assert.ok((await contents.boundingBox()).height < 1)
  await group.click()
  await add.click()
  assert.deepEqual(await animationNames(modal), [])
  await page.keyboard.press('Escape')
  await frame()
  assert.equal(await modal.count(), 0, 'Reduced motion does not retain a closing dialog')
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
  await frame()
  assert.equal((await sidebar.boundingBox()).width, 0)
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await add.click()
  assert.ok((await animationNames(modal)).includes('dialog-enter'), 'Preference changes apply without restarting')
  await settle()
  await page.screenshot({ path: 'artifacts/motion-dialog.png', scale: 'css' })
  await page.keyboard.press('Escape')
  await modal.waitFor({ state: 'detached' })
  assert.deepEqual(errors, [], 'No renderer or React errors')
  console.log('PASS: animated settings switch, live reduced-motion preference and no orphaned overlays')
} catch (error) {
  const page = app.windows()[0]
  if (page) await page.screenshot({ path: 'artifacts/motion-failure.png', scale: 'css' }).catch(() => {})
  throw error
} finally { await app.close() }
