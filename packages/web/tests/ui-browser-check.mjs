// 使用本地缓存的 Playwright 运行真实 Chrome 验收；不添加项目依赖。
// node tests/ui-browser-check.mjs <playwright/index.mjs 的绝对路径>
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const { chromium } = await import(pathToFileURL(resolve(process.argv[2])).href)
const shots = fileURLToPath(new URL('../.tmp-shots/', import.meta.url))
const baseURL = 'http://127.0.0.1:18790'
const storage = JSON.parse(await readFile(`${shots}state.json`, 'utf8'))
const origin = storage.origins.find((item) => item.origin === baseURL) ?? { origin: baseURL, localStorage: [] }
if (!storage.origins.includes(origin)) storage.origins.push(origin)
origin.localStorage = origin.localStorage.filter((item) => !['rt.wizardDone', 'rt.theme'].includes(item.name))
origin.localStorage.push({ name: 'rt.wizardDone', value: '1' })
await writeFile(`${shots}state.json`, JSON.stringify(storage, null, 2))
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []
const checks = []
let captures = 0
function ok(name) {
  checks.push(name)
  console.log(`通过：${name}`)
}
try {
  const context = await browser.newContext({ baseURL, storageState: storage, viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  const { companies } = await (await context.request.get('/api/companies')).json()
  let room
  let roomCompany
  for (const company of companies) {
    const body = await (await context.request.get(`/api/companies/${company.id}/rooms`)).json()
    const rooms = Array.isArray(body) ? body : body.rooms
    if (rooms?.length) {
      room = rooms[0]
      roomCompany = company.id
      break
    }
  }
  assert.ok(room, '样例房间必须存在')
  await page.goto('/styleguide')
  await page.getByRole('heading', { name: '样式总览', exact: true }).waitFor()
  assert.equal(await page.evaluate(() => CSS.supports('color', 'light-dark(white, black)')), true)
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize(viewport)
      await page.goto('/styleguide')
      await page.getByRole('heading', { name: '样式总览', exact: true }).waitFor()
      await page.screenshot({ path: `${shots}styleguide-${colorScheme}-${viewport.width}.png`, fullPage: true })
      captures++
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    for (const route of ['team', 'knowledge', 'settings', `rooms/${room.id}`]) {
      await page.evaluate((id) => localStorage.setItem('rt.companyId', id), route.startsWith('rooms') ? roomCompany : companies[0].id)
      await page.goto(`/${route}`)
      await page.getByRole('heading', { level: 1 }).first().waitFor()
      await page.waitForLoadState('networkidle')
      if (route === 'settings') await page.getByText('正在检测执行者…', { exact: true }).waitFor({ state: 'hidden' })
      await page.screenshot({ path: `${shots}${route.split('/')[0]}-${colorScheme}.png`, fullPage: true })
      captures++
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    }
  }
  ok('12 张双主题截图及 1024/1440 总览无横向溢出')
  const roomTabs = page.getByRole('tablist', { name: '房间面板' })
  await roomTabs.getByRole('tab', { name: '行动项' }).focus()
  await page.keyboard.press('ArrowRight')
  assert.equal(await roomTabs.getByRole('tab', { name: '任务', exact: true }).getAttribute('aria-selected'), 'true')
  await page.keyboard.press('End')
  assert.equal(await roomTabs.getByRole('tab', { name: '进度' }).getAttribute('aria-selected'), 'true')
  await page.keyboard.press('Home')
  assert.equal(await roomTabs.getByRole('tab', { name: '行动项' }).getAttribute('tabindex'), '0')
  ok('真实房间 Tabs 方向键、Home / End 与 roving tabindex')

  await page.goto('/styleguide')
  await page.getByRole('radio', { name: '浅色', exact: true }).check()
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(244, 246, 248)')
  await page.reload()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.getByRole('radio', { name: '深色', exact: true }).check()
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(22, 27, 34)')
  assert.deepEqual(await page.locator('meta[name="theme-color"]').evaluateAll((nodes) => nodes.map((node) => node.content)), [
    '#161B22',
    '#161B22',
  ])
  await page.getByRole('radio', { name: '跟随系统' }).check()
  assert.equal(await page.locator('html').getAttribute('data-theme'), null)
  await page.emulateMedia({ colorScheme: 'dark' })
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(22, 27, 34)')
  ok('显式主题覆盖系统、刷新持久化、恢复跟随系统与 theme-color')

  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    const matrix = page.getByRole('table', { name: '四种变体，两档高度' })
    const expected =
      colorScheme === 'light'
        ? {
            primary: ['rgb(40, 78, 131)', 'rgb(32, 63, 106)'],
            secondary: ['rgb(237, 241, 245)', 'rgb(226, 232, 240)'],
            danger: ['rgb(248, 221, 226)', 'rgb(246, 212, 219)'],
            ghost: ['rgb(237, 241, 245)', 'rgb(226, 232, 240)'],
          }
        : {
            primary: ['rgb(184, 210, 248)', 'rgb(209, 226, 251)'],
            secondary: ['rgb(43, 53, 66)', 'rgb(53, 66, 82)'],
            danger: ['rgb(86, 49, 60)', 'rgb(102, 59, 71)'],
            ghost: ['rgb(43, 53, 66)', 'rgb(53, 66, 82)'],
          }
    for (const [variant, [hover, pressed]] of Object.entries(expected)) {
      for (const size of [32, 36]) {
        const row = matrix.getByRole('row').filter({ has: page.getByRole('rowheader', { name: `${variant} / ${size}`, exact: true }) })
        const buttons = row.getByRole('button')
        const button = buttons.nth(1)
        const rect = await buttons.nth(0).boundingBox()
        assert.equal(rect.height, size)
        assert.equal((await buttons.nth(3).boundingBox()).width, rect.width)
        assert.equal(await buttons.nth(2).evaluate((node) => getComputedStyle(node).opacity), '1')
        await button.hover()
        await page.waitForTimeout(120)
        assert.equal(await button.evaluate((node) => getComputedStyle(node).backgroundColor), hover)
        await page.mouse.down()
        await page.waitForTimeout(120)
        assert.equal(await button.evaluate((node) => getComputedStyle(node).backgroundColor), pressed)
        await page.mouse.move(0, 0)
        await page.mouse.up()
      }
    }
    await matrix.getByRole('button', { name: '保存设置', exact: true }).first().focus()
    await matrix.screenshot({ path: `${shots}buttons-${colorScheme}.png` })
    captures++
  }
  ok('按钮四变体双尺寸、busy 宽度、禁用无透明度、双主题 hover / pressed 色值')

  const url = page.getByLabel('来源网址', { exact: false })
  assert.equal(await url.getAttribute('aria-invalid'), 'true')
  assert.equal((await url.getAttribute('aria-describedby')).split(' ').length, 2)
  assert.equal(await url.getAttribute('spellcheck'), 'false')
  await url.focus()
  assert.equal(await url.evaluate((node) => getComputedStyle(node).outlineWidth), '2px')
  await page.screenshot({ path: `${shots}field-focus-dark.png` })
  captures++
  const toggle = page.getByRole('switch', { name: '自动提取行动项' })
  assert.equal((await toggle.boundingBox()).width, 32)
  assert.equal((await toggle.boundingBox()).height, 20)
  await toggle.focus()
  await page.keyboard.press('Space')
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  ok('Field 错误与提示关联、路径拼写策略、2px 焦点环、Switch Space')

  const trigger = page.getByRole('button', { name: '打开对话框', exact: true })
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await trigger.click()
    assert.equal(await page.getByRole('textbox', { name: '议题名称' }).evaluate((node) => node === document.activeElement), true)
    await page.screenshot({ path: `${shots}dialog-${colorScheme}.png` })
    captures++
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Shift+Tab')
    assert.equal(await page.evaluate(() => !!document.activeElement.closest('dialog')), true)
    await page.keyboard.press('Escape')
    assert.equal(await trigger.evaluate((node) => node === document.activeElement), true)
  }
  ok('Dialog 初始焦点、模态 Tab 约束、Escape 与返回触发器')

  await page.clock.install()
  await page.getByRole('button', { name: '错误提示（自动推断）' }).click()
  const errorToast = page.getByRole('alert').filter({ hasText: '连接失败，请检查端点地址后重试。' })
  await page.clock.fastForward(10000)
  assert.equal(await errorToast.count(), 1)
  await page.screenshot({ path: `${shots}toast-error-dark.png` })
  captures++
  await errorToast.getByRole('button', { name: '关闭提示' }).click()
  for (const mode of ['hover', 'focus']) {
    await page.getByRole('button', { name: '成功提示', exact: true }).click()
    const toast = page.getByRole('status').filter({ hasText: '设置已保存。' })
    if (mode === 'hover') await toast.hover()
    else await toast.getByRole('button', { name: '关闭提示' }).focus()
    await page.clock.fastForward(5000)
    assert.equal(await toast.count(), 1)
    await page.mouse.move(0, 0)
    await trigger.focus()
    await page.clock.fastForward(3600)
    assert.equal(await toast.count(), 0)
  }
  ok('Error 自动推断并常驻，Toast 悬停与焦点暂停，离开后消失')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(
    await page
      .locator('svg g')
      .filter({ has: page.locator('path[d="M21 12a9 9 0 1 1-9-9"]') })
      .first()
      .evaluate((node) => getComputedStyle(node).animationName),
    'none',
  )
  ok('减少动态偏好关闭 loader 动画')
  assert.deepEqual(errors, [])
  await writeFile(`${shots}browser-results.json`, JSON.stringify({ browser: browser.version(), captures, checks, errors }, null, 2))
  console.log(`完成 ${checks.length} 组交互检查，${captures} 张截图，无页面异常。`)
} finally {
  await browser.close()
}
