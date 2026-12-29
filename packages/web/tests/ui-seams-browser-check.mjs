// 先在 18794 用一次性链接登录并保存状态；不修改真实审阅树或样例任务。
// node packages/web/tests/ui-seams-browser-check.mjs <playwright/index.mjs> <登录态 JSON>
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const { chromium } = await import(pathToFileURL(resolve(process.argv[2])).href)
const baseURL = 'http://127.0.0.1:18794'
const roomId = '103e5a9d-be76-4f37-9cfc-9dbe3b51e2a9'
const companyId = 'e34d2c86c26d'
const prefix = `/api/companies/${companyId}`
const output = resolve('output/playwright')
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const checks = []
const errors = []
function ok(name) {
  checks.push(name)
  console.log(`通过：${name}`)
}
try {
  const context = await browser.newContext({ baseURL, storageState: resolve(process.argv[3]) })
  await context.addInitScript(
    ({ companyId }) => {
      localStorage.setItem('rt.wizardDone', '1')
      localStorage.setItem('rt.companyId', companyId)
      localStorage.removeItem('rt.theme')
    },
    { companyId },
  )
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  const { tasks } = await (await context.request.get(`${prefix}/rooms/${roomId}/tasks`)).json()
  const reviewTask = tasks.find((task) => task.id === 'ui-task-1')
  assert.equal(reviewTask.status, 'needs_review')
  const details = page.locator('#room-details')
  const card = page.locator('#task-ui-task-1')
  async function openTasks() {
    if (!(await details.isVisible())) await page.getByRole('button', { name: '详情', exact: true }).click()
    await page.getByRole('tab', { name: /^任务/ }).click()
    await card.waitFor()
  }
  async function openReview() {
    await card.getByRole('button', { name: '审阅', exact: true }).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: '关闭审阅' }).waitFor()
    await page.waitForFunction(() => document.activeElement?.textContent === '关闭审阅')
    assert.equal(await details.count(), 1)
    assert.equal(await details.getAttribute('hidden'), '')
    assert.equal(await details.getAttribute('inert'), '')
    await page.getByRole('navigation', { name: '改动文件' }).waitFor()
    assert.ok((await page.getByLabel('Unified diff').innerText()).includes('diff --git'))
  }
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    for (const [width, height] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height })
      await page.goto(`/rooms/${roomId}`)
      await page.getByRole('log', { name: '讨论消息' }).waitFor()
      await page.getByText('本轮结束：', { exact: false }).waitFor()
      await page.screenshot({ path: `${output}/room-${theme}-${width}.png` })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      if (width === 1024) assert.equal(await page.locator('main header').getByRole('button', { name: '详情', exact: true }).count(), 1)
      if (width === 390) {
        assert.equal(await page.locator('main h1').isVisible(), false)
        assert.ok(
          await page
            .getByRole('button', { name: '讨论控制菜单' })
            .locator('path')
            .evaluate((el) => el.getBBox().height > 0),
        )
      }
      await openTasks()
      await details.locator('summary').filter({ hasText: '房间设置' }).click()
      await card.getByRole('button', { expanded: false }).click()
      await openReview()
      const main = await page.locator('main').boundingBox()
      assert.equal(Math.round(main.width), width >= 769 ? width - 224 : width)
      await page.screenshot({ path: `${output}/review-${theme}-${width}.png` })
      await page.getByRole('button', { name: '关闭审阅' }).click()
      await page.waitForFunction(() => document.activeElement?.textContent === '审阅')
      assert.equal(await page.getByRole('tab', { name: /^任务/ }).getAttribute('aria-selected'), 'true')
      assert.equal(await card.getByRole('button', { expanded: true }).count(), 1)
      assert.equal(await details.locator('details').first().getAttribute('open'), '')
      await page.screenshot({ path: `${output}/returned-${theme}-${width}.png` })
      ok(`${theme} ${width}：布局、真实 diff、键盘审阅焦点归还、标签和展开态保留`)
    }
  }
  // 写操作仅替换浏览器响应：验证焦点生命周期，不触碰只读 review-tree。
  for (const action of ['merge', 'discard']) {
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.goto(`/rooms/${roomId}`)
    await openTasks()
    await openReview()
    await page.route(`**/tasks/ui-task-1/${action}`, (route) =>
      route.fulfill({
        json: {
          task: { ...reviewTask, status: action === 'merge' ? 'merged' : 'discarded', updatedAt: new Date().toISOString() },
          note: '浏览器验收响应',
        },
      }),
    )
    await page.getByRole('button', { name: action === 'merge' ? '合并' : '丢弃', exact: true }).click()
    if (action === 'discard') await page.getByRole('button', { name: '确认丢弃', exact: true }).click()
    await page.waitForFunction(() => document.activeElement?.id === 'task-ui-task-1')
    assert.equal(await details.isVisible(), true)
    ok(`${action} 模拟成功：任务行获得焦点，详情仍可见`)
    await page.unroute(`**/tasks/ui-task-1/${action}`)
  }
  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 })
    await page.goto(`/rooms/${roomId}`)
    await page.getByRole('button', { name: '详情', exact: true }).click()
    await page.getByRole('tab', { name: '进度', exact: true }).click()
    await page.route('**/digest', (route) =>
      route.fulfill({
        json: {
          canStartNextTurn: true,
          message: {
            id: `seam-digest-${width}`,
            roomId,
            senderType: 'system',
            senderName: '系统',
            kind: 'digest',
            content: '浏览器验收进度摘要',
            createdAt: new Date().toISOString(),
            seq: 999,
          },
        },
      }),
    )
    await page.getByRole('button', { name: '生成摘要', exact: true }).click()
    const toast = page.getByRole('status').filter({ hasText: '进度摘要已发布到讨论室' })
    await toast.waitFor()
    assert.equal(await details.isVisible(), false)
    assert.equal(await toast.evaluate((el) => Boolean(el.closest('[inert], [hidden]'))), false)
    assert.equal(await page.getByRole('button', { name: '关闭提示' }).count(), 1)
    await page.screenshot({ path: `${output}/toast-dark-${width}.png` })
    ok(`${width}：生成摘要关闭抽屉后，唯一 Toast 可见且未被 inert 隔离`)
    await page.unroute('**/digest')
  }
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/team')
    await page.locator('main button[aria-pressed="false"]').first().click()
    const selected = page.locator('main button[aria-pressed="true"]').first()
    await selected.waitFor()
    await selected.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    assert.equal(await selected.evaluate((el) => el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) >= 2), true)
    await page.screenshot({ path: `${output}/team-focus-${theme}.png` })
    ok(`${theme}：团队选中卡保留键盘焦点环`)
  }
  await page.goto('/company')
  await page.getByLabel('公司介绍与共同背景').waitFor()
  await page.route(`**${prefix}/profile`, (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ json: route.request().postDataJSON() }) : route.continue(),
  )
  await page.getByRole('button', { name: '保存公司档案', exact: true }).click()
  await page.getByRole('status').filter({ hasText: '公司档案已保存' }).waitFor()
  assert.equal(await page.getByRole('button', { name: '关闭提示' }).count(), 1)
  await page.getByRole('button', { name: '关闭提示' }).click()
  for (const [route, title] of [
    ['/companies', '公司'],
    ['/settings', '设置'],
  ]) {
    await page.goto(route)
    await page.getByRole('heading', { level: 1 }).filter({ hasText: title }).waitFor()
  }
  ok('资源页共享主壳 Toast：公司档案模拟保存可见，设置与公司管理页面正常挂载')
  const guest = await browser.newContext({ baseURL, viewport: { width: 1024, height: 768 } })
  const login = await guest.newPage()
  // 桌面样例未设密码；模拟服务器鉴权状态以检查 /login 和 /setup 的真实页面。
  let passwordSet = true
  await guest.route('**/api/auth/status', (route) => route.fulfill({ json: { mode: 'server', passwordSet, authenticated: false } }))
  await login.goto('/login')
  await login.getByLabel('访问密码', { exact: false }).waitFor()
  assert.equal(await login.locator('#password').evaluate((el) => el === document.activeElement), true)
  await login.screenshot({ path: `${output}/login-focus.png` })
  await guest.route('**/api/auth/login', (route) =>
    route.fulfill({ status: 429, json: { error: 'rate_limited', message: '请在 30 秒后重试' } }),
  )
  await login.getByLabel('访问密码', { exact: false }).fill('test-password')
  await login.getByRole('button', { name: '登录', exact: true }).click()
  await login.getByRole('alert').waitFor()
  assert.equal(await login.getByRole('alert').count(), 1)
  assert.ok((await login.getByRole('alert').innerText()).includes('30'))
  passwordSet = false
  await login.goto('/setup')
  await login.getByLabel('设置访问密码', { exact: false }).waitFor()
  assert.equal(await login.locator('#password').evaluate((el) => el === document.activeElement), true)
  assert.equal(await login.getByRole('listitem').filter({ hasText: '讨论模型' }).count(), 1)
  await login.screenshot({ path: `${output}/setup-wizard.png` })
  ok('服务器状态模拟：登录自动聚焦、429 仅显示一次真实错误、setup 直达五步向导')
  assert.deepEqual(errors, [])
  await writeFile(`${output}/checks.json`, JSON.stringify({ checks, errors }, null, 2))
  console.log(`${checks.length} 组浏览器检查全部通过`)
} finally {
  await browser.close()
}
