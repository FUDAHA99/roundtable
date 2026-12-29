import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkflowStore } from '../src/workflow/store.js'
import { constantTimeTokenEquals, generateWebhookToken, MAX_WEBHOOK_INPUT_CHARS, parseWebhookPayload } from '../src/workflow/webhook.js'

test('generateWebhookToken 与 constantTimeTokenEquals：长度稳定、不等长安全返回 false', () => {
  const t1 = generateWebhookToken()
  const t2 = generateWebhookToken()
  assert.equal(t1.length, 32)
  assert.notEqual(t1, t2)
  assert.equal(constantTimeTokenEquals(t1, t1), true)
  assert.equal(constantTimeTokenEquals(t1, t2), false)
  assert.equal(constantTimeTokenEquals(t1, 'short'), false)
  assert.equal(constantTimeTokenEquals(undefined, t1), false)
})

test('parseWebhookPayload：支持通用 JSON、纯文本、超长截断与 GitHub Issue 过滤', () => {
  assert.deepEqual(parseWebhookPayload({ rawText: '{}', githubEvent: 'ping', filter: 'github_issue_opened' }), { kind: 'pong' })

  const ignoredEvent = parseWebhookPayload({
    rawText: '{"action":"created"}',
    githubEvent: 'issue_comment',
    filter: 'github_issue_opened',
  })
  assert.equal(ignoredEvent.kind, 'ignored')

  const ignoredAction = parseWebhookPayload({
    rawText: JSON.stringify({ action: 'closed', issue: { number: 7, title: '关闭的问题' } }),
    githubEvent: 'issues',
    filter: 'github_issue_opened',
  })
  assert.equal(ignoredAction.kind, 'ignored')

  const opened = parseWebhookPayload({
    rawText: JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/app' },
      issue: {
        number: 42,
        title: '结账页白屏',
        html_url: 'https://github.com/acme/app/issues/42',
        user: { login: 'alice' },
        body: 'iOS Safari 必现',
      },
    }),
    githubEvent: 'issues',
    filter: 'github_issue_opened',
  })
  assert.equal(opened.kind, 'trigger')
  if (opened.kind === 'trigger') {
    assert.match(opened.input, /\[GitHub Issue acme\/app #42\] 结账页白屏/)
    assert.match(opened.input, /https:\/\/github\.com\/acme\/app\/issues\/42/)
    assert.match(opened.input, /@alice/)
    assert.match(opened.input, /iOS Safari 必现/)
  }

  const generic = parseWebhookPayload({
    rawText: JSON.stringify({ title: 'CPU 告警', message: 'db-primary 持续 95%' }),
    contentType: 'application/json',
    filter: 'any',
  })
  assert.deepEqual(generic, { kind: 'trigger', input: 'CPU 告警\n\ndb-primary 持续 95%' })

  const huge = parseWebhookPayload({ rawText: '甲'.repeat(MAX_WEBHOOK_INPUT_CHARS + 500), contentType: 'text/plain' })
  assert.equal(huge.kind, 'trigger')
  if (huge.kind === 'trigger') assert.equal([...huge.input].length, MAX_WEBHOOK_INPUT_CHARS)

  const brokenJson = parseWebhookPayload({ rawText: '{bad', contentType: 'application/json' })
  assert.equal(brokenJson.kind, 'bad_request')
})

test('WorkflowStore：创建 webhook 工作流自动补齐令牌，更新保留原令牌，rotateWebhookToken 轮换令牌', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-wf-hook-'))
  const store = new WorkflowStore(dir, 'c1')
  const created = await store.create({
    name: '告警复盘',
    description: '',
    enabled: true,
    trigger: { kind: 'webhook', filter: 'any' },
    steps: { meeting: { templateId: 'tpl-1', topicTemplate: '告警：{{input}}' } },
  })
  assert.equal(created.trigger.kind, 'webhook')
  const firstToken = created.trigger.kind === 'webhook' ? created.trigger.token : undefined
  assert.ok(firstToken && firstToken.length >= 24)

  const updated = await store.update(created.id, {
    trigger: { kind: 'webhook', filter: 'github_issue_opened' },
  })
  assert.equal(updated.trigger.kind, 'webhook')
  if (updated.trigger.kind === 'webhook') {
    assert.equal(updated.trigger.token, firstToken, '未传 token 时保留已有令牌')
    assert.equal(updated.trigger.filter, 'github_issue_opened')
  }

  const rotated = await store.rotateWebhookToken(created.id)
  assert.equal(rotated.trigger.kind, 'webhook')
  if (rotated.trigger.kind === 'webhook') {
    assert.ok(rotated.trigger.token && rotated.trigger.token !== firstToken)
  }

  const manual = await store.create({
    name: '手动会',
    description: '',
    enabled: true,
    trigger: { kind: 'manual' },
    steps: { meeting: { templateId: 'tpl-1', topicTemplate: '{{input}}' } },
  })
  await assert.rejects(() => store.rotateWebhookToken(manual.id), /未启用 Webhook/)
})
