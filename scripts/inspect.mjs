import { _electron as electron } from 'playwright'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'

await mkdir('artifacts', { recursive: true })
const env = { ...process.env, POSTERN_USER_DATA: await mkdtemp(resolve('artifacts/inspect-')) }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.'], env })
try {
  const page = await app.firstWindow()
  page.on('pageerror', error => console.error('PAGE ERROR:', error.message))
  await page.getByRole('heading', { name: '主机', exact: true }).waitFor()
  await page.evaluate(() => document.fonts.ready)
  console.log('Window:', await page.title(), 'Bridge:', await page.evaluate(() => !!window.postern))
  await page.screenshot({ path: 'artifacts/workspace.png', scale: 'css', animations: 'disabled' })
  await page.getByRole('link', { name: '命令片段', exact: true }).click()
  await page.getByRole('heading', { name: '命令片段', exact: true }).waitFor()
  await page.screenshot({ path: 'artifacts/snippets.png', scale: 'css', animations: 'disabled' })
  await page.getByRole('link', { name: '加密备份', exact: true }).click()
  await page.getByRole('heading', { name: '加密备份', exact: true }).waitFor()
  await page.screenshot({ path: 'artifacts/backup.png', scale: 'css', animations: 'disabled' })
  await page.getByRole('link', { name: '身份管理', exact: true }).click()
  await page.getByRole('heading', { name: '身份管理', exact: true }).waitFor()
  await page.screenshot({ path: 'artifacts/identities.png', scale: 'css', animations: 'disabled' })
  await page.getByRole('link', { name: '偏好设置', exact: true }).click()
  await page.getByRole('heading', { name: '偏好设置', exact: true }).waitFor()
  await page.screenshot({ path: 'artifacts/settings.png', scale: 'css', animations: 'disabled' })
  await page.getByRole('button', { name: '返回工作区', exact: true }).click()
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setMinimumSize(320, 480); w.setContentSize(900, 700) })
  await page.waitForFunction(() => window.innerWidth === 900)
  await page.screenshot({ path: 'artifacts/workspace-900.png', scale: 'css', animations: 'disabled' })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(390, 844))
  await page.waitForFunction(() => window.innerWidth === 390)
  await page.screenshot({ path: 'artifacts/workspace-390.png', scale: 'css', animations: 'disabled' })
  console.log('Responsive overflow:', await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
  console.log('Screenshots saved to artifacts/.')
} finally { await app.close() }
