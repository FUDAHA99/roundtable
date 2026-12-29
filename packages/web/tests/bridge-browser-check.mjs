// 启动 brief 中的隔离 fake 服务后运行：node packages/web/tests/bridge-browser-check.mjs <playwright/index.mjs> <一次性登录地址>
// 未配置模型时不启动讨论；截图和登录态只写入已忽略的 .tmp-shots/v3u1。
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(pathToFileURL(resolve(process.argv[2])).href)
const baseURL = 'http://127.0.0.1:18794'
const shots = resolve('.tmp-shots/v3u1')
await mkdir(shots, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []
const captures = []
try {
  let storage
  try {
    storage = JSON.parse(await readFile(`${shots}/state.json`, 'utf8'))
  } catch {
    /* 首次运行通过一次性地址登录。 */
  }
  const context = await browser.newContext({ baseURL, storageState: storage, viewport: { width: 1440, height: 1000 } })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  if (!storage) await page.goto(process.argv[3])
  else await page.goto('/')
  await page.evaluate(() => {
    localStorage.setItem('rt.wizardDone', '1')
    localStorage.removeItem('rt.theme')
  })
  await context.storageState({ path: `${shots}/state.json` })
  const request = async (path, data, method = 'POST') => {
    const response = await context.request.fetch(path, { method, ...(data === undefined ? {} : { data }) })
    assert.ok(response.ok(), `${method} ${path}: ${await response.text()}`)
    return response.json()
  }
  const { companies } = await request('/api/companies', undefined, 'GET')
  const root = `/api/companies/${companies[0].id}`
  const old = await request(`${root}/bridge/connections`, undefined, 'GET')
  for (const c of old.connections)
    if (c.platform === 'fake' && c.name.startsWith('客户协作测试 '))
      await request(`${root}/bridge/connections/${c.id}`, undefined, 'DELETE')
  await page.goto('/bridge')
  await page.getByRole('heading', { name: '群聊连接', exact: true }).waitFor()
  await page.getByRole('button', { name: '新建连接', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建群聊连接' })
  await dialog.getByLabel('平台', { exact: true }).selectOption('fake')
  const connectionName = `客户协作测试 ${Date.now().toString().slice(-6)}`
  await dialog.getByRole('textbox', { name: /名称/ }).fill(connectionName)
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const article = page.getByRole('article').filter({ has: page.getByRole('heading', { name: connectionName, exact: true }) })
  await article.getByRole('switch').click()
  await article.getByText('已连接', { exact: true }).waitFor()
  const { connections } = await request(`${root}/bridge/connections`, undefined, 'GET')
  const connection = connections.find((c) => c.name === connectionName)
  assert.ok(connection)
  const { templates } = await request(`${root}/templates`, undefined, 'GET')
  const room = await request(`${root}/rooms`, { title: '客户需求对齐', topic: '确认交付范围与下一步安排', templateId: templates[0].id })
  await page.goto(`/rooms/${room.id}`)
  await page.getByRole('tab', { name: '群聊', exact: true }).click()
  await page.getByLabel('选择连接', { exact: true }).selectOption(connection.id)
  await page.getByRole('button', { name: '生成绑定码', exact: true }).click()
  const codeNode = page.locator('[class*="code"]').filter({ hasText: /^\d{6}$/ })
  await codeNode.waitFor()
  const code = await codeNode.textContent()
  await page.screenshot({ path: `${shots}/bind-code.png`, fullPage: true })
  await request(`${root}/bridge/connections/${connection.id}/fake-inbound`, {
    text: `绑定 ${code}`,
    chatId: 'chat-1-' + room.id,
    senderId: 'boss',
    internal: true,
  })
  await page.getByText('已绑定', { exact: true }).waitFor()
  await request(`${root}/bridge/connections/${connection.id}/fake-inbound`, {
    text: '希望第一版先支持客户需求确认，交付时间可以安排在下周吗？',
    chatId: 'chat-1-' + room.id,
    senderId: 'customer-wang',
    senderName: '王总',
    internal: false,
  })
  await page.getByRole('article', { name: '客户·王总的发言' }).waitFor()
  await page.getByText('客户·王总 在群里留言了，开始讨论时会带上', { exact: true }).waitFor()
  await request(`${root}/bridge/connections/${connection.id}/fake-inbound`, {
    text: '我补充一下验收要求：移动端需要完整展示讨论结论与客户留言。',
    chatId: 'chat-1-' + room.id,
    senderId: 'colleague-li',
    senderName: '李四',
    internal: true,
  })
  await page.getByRole('article', { name: '同事·李四的发言' }).waitFor()
  await page.getByText('群聊策略与发言人', { exact: true }).click()
  await page.getByLabel('客户·王总的别名', { exact: true }).fill('王经理')
  await page.getByRole('button', { name: '保存群聊设置' }).click()
  await page.getByText('群聊设置已保存', { exact: true }).waitFor()
  const state = await request(`${root}/rooms/${room.id}/bridge`, undefined, 'GET')
  assert.equal(state.binding.aliases['customer-wang'], '王经理')
  assert.equal(state.binding.approval, 'required')
  assert.ok(state.outbox.some((x) => x.kind === 'notice'))
  assert.ok(state.outbox.some((x) => x.kind === 'ack'))
  await context.storageState({ path: `${shots}/state.json` })
  async function capture(name) {
    await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name)
    captures.push(name)
  }
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
      await page.goto('/bridge')
      await page.getByRole('heading', { name: connectionName, exact: true }).waitFor()
      await capture(`bridge-${theme}-${width}`)
      await page.goto(`/rooms/${room.id}`)
      await page.getByRole('article', { name: '同事·李四的发言' }).waitFor()
      await capture(`discussion-${theme}-${width}`)
      if (width < 1200) await page.getByRole('button', { name: '详情', exact: true }).click()
      await page.getByRole('tab', { name: '群聊', exact: true }).click()
      await page.getByText('已绑定', { exact: true }).waitFor()
      await page.getByText(/^发送历史/).click()
      await page.getByText('回执', { exact: true }).waitFor()
      await capture(`room-bridge-${theme}-${width}`)
      // 辅助截图覆盖设置和发言人；滚动的是已有详情栏 / 抽屉。
      await page.getByText('群聊策略与发言人', { exact: true }).click()
      await page.getByLabel('客户·王总的别名', { exact: true }).scrollIntoViewIfNeeded()
      await capture(`members-${theme}-${width}`)
    }
  }
  // 未接模型：只在浏览器拦截响应验证审批控件，不冒充服务端生成摘要或平台送达。
  const at = new Date().toISOString()
  let fixtureItems = [
    {
      id: 'fixture-approval',
      bindingId: state.binding.id,
      roomId: room.id,
      kind: 'summary',
      text: '建议下周交付第一版。请确认移动端验收范围，团队会据此安排下一步。',
      status: 'pending_approval',
      attempts: 0,
      sentChunks: 0,
      createdAt: at,
      updatedAt: at,
    },
    {
      id: 'fixture-failed',
      bindingId: state.binding.id,
      roomId: room.id,
      kind: 'convergence',
      text: '已确认需求范围，等待补充验收清单。',
      status: 'failed',
      error: '网络暂时不可用，请检查连接后重试。',
      attempts: 1,
      sentChunks: 0,
      createdAt: at,
      updatedAt: at,
    },
  ]
  await page.route(`**${root}/rooms/${room.id}/bridge`, async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({ response, json: { ...body, outbox: [...fixtureItems, ...body.outbox] } })
  })
  let approvedText
  await page.route('**/bridge/outbox/fixture-approval/approve', async (route) => {
    approvedText = route.request().postDataJSON().text
    fixtureItems[0] = { ...fixtureItems[0], text: approvedText, status: 'sent' }
    await route.fulfill({ json: { item: fixtureItems[0] } })
  })
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
      await page.goto(`/rooms/${room.id}`)
      if (width < 1200) await page.getByRole('button', { name: '详情', exact: true }).click()
      await page.getByRole('tab', { name: /群聊/ }).click()
      await page.getByLabel('发给群里的正文').waitFor()
      await capture(`fixture-outbox-${theme}-${width}`)
    }
    await page.goto('/bridge')
    await page.getByRole('button', { name: '新建连接', exact: true }).click()
    await page.getByRole('dialog', { name: '新建群聊连接' }).waitFor()
    await capture(`form-feishu-${theme}-390`)
    await page.getByLabel('平台', { exact: true }).selectOption('wecom')
    await capture(`form-wecom-${theme}-390`)
    assert.equal(await page.getByLabel('收哪些消息', { exact: true }).count(), 0)
    await page.getByRole('button', { name: '取消', exact: true }).click()
  }
  await page.goto(`/rooms/${room.id}`)
  await page.getByRole('button', { name: '详情', exact: true }).click()
  await page.getByRole('tab', { name: /群聊/ }).click()
  await page.getByLabel('发给群里的正文').fill('编辑后确认：下周交付第一版，验收范围以清单为准。')
  await page.getByRole('button', { name: '发出', exact: true }).click()
  await page.getByLabel('发给群里的正文').waitFor({ state: 'hidden' })
  assert.equal(approvedText, '编辑后确认：下周交付第一版，验收范围以清单为准。')
  assert.deepEqual(errors, [])
  await writeFile(
    `${shots}/result.json`,
    JSON.stringify(
      {
        roomId: room.id,
        connectionId: connection.id,
        captures,
        errors,
        modelDiscussion: 'skipped: no model configured',
        pendingApproval:
          'real outbox empty; editing and approval request verified separately with browser response fixture and store tests',
      },
      null,
      2,
    ),
  )
  console.log(
    `通过：真实 fake 连接、绑定码、WS 绑定与客人消息、留言 Toast、别名保存、自动回执历史；${captures.length + 1} 张截图；无页面异常。`,
  )
} finally {
  await browser.close()
}
