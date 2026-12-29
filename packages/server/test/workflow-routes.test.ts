import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExecutorAdapter } from '@roundtable/core/executor/adapter'
import { TaskQueue } from '@roundtable/core/executor/queue'
import type { RunEventDraft } from '@roundtable/core/executor/types'
import type { LlmClient, StreamResult } from '@roundtable/core/llm'
import { runGit } from '@roundtable/core/review/git'
import { companyApp } from './helpers/company-app.js'

const SUCCESS = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{require('fs').appendFileSync('README.md','\\n## 许可证\\nMIT\\n');console.log(JSON.stringify({type:'text',text:'加了许可证一节'}));process.exit(0)})`
const adapter: ExecutorAdapter = {
  id: 'codex',
  buildCommand: (input, entry) => ({ bin: entry.bin, args: [...entry.args], stdin: input.prompt }),
  parseLine: (line): RunEventDraft[] => {
    try {
      const j = JSON.parse(line) as { type?: string; text?: string }
      return [{ type: j.type === 'text' ? 'text' : 'raw', text: j.text ?? line }]
    } catch {
      return [{ type: 'raw', text: line }]
    }
  },
  finalize: async ({ events }) => ({ summary: events.filter((e) => e.type === 'text').at(-1)?.text ?? '' }),
}

/** 假模型：发言一句话；提取返回一条归架构师的 high 行动项 */
const llm: LlmClient = {
  async chatJson() {
    return {
      summary: '讨论了给项目加许可证。',
      decisions: ['加 MIT 许可证'],
      disagreements: [],
      open_questions: [],
      action_items: [
        {
          title: '在 README 加许可证一节',
          description: '在 README 末尾加 ## 许可证，写 MIT。',
          rationale: '开源需要',
          owner_role: '技术负责人 / 架构师',
          priority: 'high',
        },
      ],
    } as never
  },
  async chatText() {
    return '## 已定\n- 加许可证\n## 未定\n- 无'
  },
  async ping() {},
  async chatStream(req): Promise<StreamResult> {
    req.onDelta('同意加许可证。')
    return { text: '同意加许可证。', model: 'fake' }
  },
}

async function gitWorkspace(): Promise<string> {
  const ws = await mkdtemp(join(tmpdir(), 'rt-wf-ws-'))
  await runGit(ws, ['init', '-q'])
  await runGit(ws, ['config', 'user.email', 't@example.com'])
  await runGit(ws, ['config', 'user.name', 't'])
  await writeFile(join(ws, 'README.md'), '# 项目\n')
  await runGit(ws, ['add', '-A'])
  await runGit(ws, ['commit', '-q', '-m', 'init'])
  return ws
}

async function setup() {
  const notified: string[] = []
  const h = await companyApp({
    llm,
    notify: async (_def, text) => {
      notified.push(text)
      return { ok: true }
    },
    makeQueue: ({ data, tasks, emit, secrets, mcp }) =>
      new TaskQueue({
        data,
        tasks,
        adapters: { codex: adapter },
        resolveEntry: async () => ({ bin: process.execPath, args: ['-e', SUCCESS] }),
        buildPrompt: ({ task }) => task.title,
        resolveSecrets: (names) => secrets.resolve(names),
        mcpServers: async () => mcp.resolved(await secrets.all()),
        emit: (e) =>
          emit(
            e.type === 'task:status'
              ? { type: 'task:status', roomId: e.roomId, task: e.task }
              : { type: 'task:event', roomId: e.roomId, taskId: e.taskId, runId: e.runId, event: e.event },
          ),
        idleTimeoutMs: 10_000,
      }),
  })
  const waitRun = async (runId: string, until: (r: { status: string; phase: string }) => boolean, ms = 30_000) => {
    const t0 = Date.now()
    for (;;) {
      const r = await (await h.req(`${h.base}/workflows/runs/${runId}`)).json()
      if (until(r)) return r
      if (Date.now() - t0 > ms) throw new Error(`等待超时：${r.status}/${r.phase}\n${(r.log as string[]).join('\n')}`)
      await new Promise((res) => setTimeout(res, 40))
    }
  }
  return { ...h, notified, waitRun }
}

test('工作流：从预置新建、cron 预览、CRUD；自动派发 + 自动合并 + 摘要一路跑到 done；同一工作流不并发', async () => {
  const { req, json, base, rt, notified, waitRun, registries } = await setup()
  registries.notifiers.register({ id: 'hook', name: '测试群', type: 'webhook', url: 'https://x', source: { kind: 'builtin' } })
  assert.deepEqual(await (await req(`${base}/workflows`)).json(), { workflows: [] })
  const cron = await (await req(`${base}/workflows/cron?expr=${encodeURIComponent('0 9 * * 1')}`)).json()
  assert.equal(cron.valid, true)
  assert.equal(cron.description, '每周一 09:00')
  assert.equal((await (await req(`${base}/workflows/cron?expr=bad`)).json()).valid, false)

  assert.equal((await json(`${base}/workflows/from-preset`, 'POST', { source: 'builtin', name: '不存在' })).status, 404)
  const created = await json(`${base}/workflows/from-preset`, 'POST', { source: 'builtin', name: '研发迭代周会' })
  assert.equal(created.status, 201)
  const wf = await created.json()
  assert.equal(wf.trigger.kind, 'schedule')
  const ws = await gitWorkspace()
  const updated = await (
    await json(`${base}/workflows/${wf.id}`, 'PUT', {
      trigger: { kind: 'manual' },
      steps: {
        ...wf.steps,
        meeting: { ...wf.steps.meeting, workspacePath: ws, budget: { maxSteps: 2, maxStepsPerPersona: 1, rounds: 1, contextChars: 8000 } },
        review: { mode: 'auto_merge_sandbox', autoMergeWhen: { exitCode0: true, maxFiles: 5 } },
        notify: { channelId: 'hook', on: ['done', 'failed', 'waiting_approval', 'waiting_input'] },
      },
    })
  ).json()
  assert.equal(updated.steps.review.mode, 'auto_merge_sandbox')
  assert.equal((await (await req(`${base}/workflows`)).json()).workflows.length, 1)

  const started = await json(`${base}/workflows/${wf.id}/run`, 'POST', { input: '本周重点：许可证' })
  assert.equal(started.status, 202)
  const run = await started.json()
  assert.equal(run.status, 'running')
  assert.equal(run.phase, 'meeting')
  const conflict = await json(`${base}/workflows/${wf.id}/run`, 'POST', {})
  assert.equal(conflict.status, 409)

  const done = await waitRun(run.id, (r) => r.status === 'done' || r.status === 'failed')
  assert.equal(done.status, 'done', (done.log as string[]).join('\n'))
  assert.equal(done.phase, 'done')
  assert.equal(done.taskIds.length, 1)
  const room = await (await req(`${base}/rooms/${done.roomId}`)).json()
  assert.match(room.title, /^研发迭代周会 \d{4}-\d{2}-\d{2}$/)
  assert.match(room.topic, /本周重点：许可证/)
  assert.match(room.topic, /还没有上次摘要/)
  const task = await (await req(`${base}/tasks/${done.taskIds[0]}`)).json()
  assert.equal(task.status, 'merged', '沙箱、退出 0、有改动 → 自动合并')
  assert.equal(task.executor, 'codex')
  const msgs = await rt.data.readMessages(done.roomId)
  assert.equal(msgs.at(-1)?.kind, 'digest')
  assert.ok((done.log as string[]).some((l) => l.includes('已自动合并')))
  assert.ok(
    notified.some((t) => t.includes('已完成')),
    `通知：${notified.join(' | ')}`,
  )

  const runs = await (await req(`${base}/workflows/${wf.id}/runs`)).json()
  assert.equal(runs.runs.length, 1)
  assert.equal((await (await req(`${base}/workflows/runs`)).json()).runs.length, 1)
  assert.equal((await json(`${base}/workflows/runs/${run.id}/cancel`, 'POST')).status, 409, '结束的不能取消')

  // 第二次运行：议题里带上上次摘要
  const second = await (await json(`${base}/workflows/${wf.id}/run`, 'POST', {})).json()
  const room2 = await (await req(`${base}/rooms/${second.roomId}`)).json()
  assert.match(room2.topic, /任务进度/)
  await json(`${base}/workflows/runs/${second.id}/cancel`, 'POST')
  await rt.workflowRunner.wait(second.id)
  assert.equal((await (await req(`${base}/workflows/runs/${second.id}`)).json()).status, 'cancelled')
})

test('工作流：确认门停在 waiting_approval，continue 后走到 done；删除工作流；取消进行中的运行', async () => {
  const { req, json, base, rt, waitRun } = await setup()
  const wf = await (await json(`${base}/workflows/from-preset`, 'POST', { source: 'builtin', name: '用户问题复盘' })).json()
  await json(`${base}/workflows/${wf.id}`, 'PUT', {
    steps: { ...wf.steps, meeting: { ...wf.steps.meeting, budget: { maxSteps: 2, maxStepsPerPersona: 1, rounds: 1, contextChars: 8000 } } },
  })
  const run = await (await json(`${base}/workflows/${wf.id}/run`, 'POST', { input: '登录慢' })).json()
  const waiting = await waitRun(run.id, (r) => r.status !== 'running')
  assert.equal(waiting.status, 'waiting_approval')
  assert.equal(waiting.phase, 'enqueue')
  // 没有工作区：不派任务，直接确认 → 无任务 → 审阅无事 → 摘要 → done
  const cont = await json(`${base}/workflows/runs/${run.id}/continue`, 'POST')
  assert.equal(cont.status, 200)
  const done = await waitRun(run.id, (r) => r.status === 'done' || r.status === 'failed')
  assert.equal(done.status, 'done', (done.log as string[]).join('\n'))
  assert.equal((await json(`${base}/workflows/runs/${run.id}/continue`, 'POST')).status, 409)

  const run2 = await (await json(`${base}/workflows/${wf.id}/run`, 'POST', {})).json()
  const cancelled = await (await json(`${base}/workflows/runs/${run2.id}/cancel`, 'POST')).json()
  assert.equal(cancelled.status, 'cancelled')
  await rt.workflowRunner.wait(run2.id)
  assert.equal(rt.engine.isRunning(run2.roomId), false)

  assert.deepEqual(await (await json(`${base}/workflows/${wf.id}`, 'DELETE')).json(), { ok: true })
  assert.equal((await req(`${base}/workflows/${wf.id}`)).status, 404)
  assert.equal((await json(`${base}/workflows/${wf.id}/run`, 'POST', {})).status, 404)
})

test('Webhook 公开触发：无需登录 Cookie；支持 GitHub ping / Issue 过滤 / 防重入 / 停用拦截 / 令牌轮换 / 体积限制', async () => {
  const { app, req, json, base, rt, waitRun } = await setup()
  const templates = (await (await req(`${base}/templates`)).json()).templates as Array<{ id: string }>
  const wf = await (
    await json(`${base}/workflows`, 'POST', {
      name: 'GitHub Issue 评估',
      description: '收到新 Issue 自动开会',
      enabled: true,
      trigger: { kind: 'webhook', filter: 'github_issue_opened' },
      steps: {
        meeting: {
          templateId: templates[0]!.id,
          topicTemplate: '请评估问题：\n{{input}}',
          budget: { maxSteps: 2, maxStepsPerPersona: 1, rounds: 1, contextChars: 8000 },
        },
        enqueue: { mode: 'confirm' },
      },
    })
  ).json()
  const token = wf.trigger.token as string
  assert.ok(token && token.length >= 24)

  // 1. 不带 Cookie 发送 GitHub ping → 200 pong
  const pingRes = await app.request(`/api/webhooks/${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-github-event': 'ping' },
    body: JSON.stringify({ zen: 'hello' }),
  })
  assert.equal(pingRes.status, 200)
  assert.equal((await pingRes.json()).status, 'pong')

  // 2. GitHub closed 动作 → 200 ignored，不建运行
  const closedRes = await app.request(`/api/webhooks/${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-github-event': 'issues' },
    body: JSON.stringify({ action: 'closed', issue: { number: 8, title: '已关闭' } }),
  })
  assert.equal(closedRes.status, 200)
  assert.equal((await closedRes.json()).status, 'ignored')
  assert.equal((await (await req(`${base}/workflows/${wf.id}/runs`)).json()).runs.length, 0)

  // 3. GitHub opened 动作 → 202 started，房间议题包含 Issue 内容
  const openedRes = await app.request(`/api/webhooks/${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-github-event': 'issues' },
    body: JSON.stringify({ action: 'opened', issue: { number: 9, title: '导出 CSV 乱码', body: 'Windows Excel 打开乱码' } }),
  })
  assert.equal(openedRes.status, 202)
  const started = await openedRes.json()
  assert.equal(started.status, 'started')
  const room = await (await req(`${base}/rooms/${started.roomId}`)).json()
  assert.match(room.topic, /导出 CSV 乱码/)

  // 4. 运行尚未结束时再次触发 → 409 workflow_already_running
  const conflictRes = await app.request(`/api/webhooks/${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-github-event': 'issues' },
    body: JSON.stringify({ action: 'opened', issue: { number: 10, title: '并发请求' } }),
  })
  assert.equal(conflictRes.status, 409)
  assert.equal((await conflictRes.json()).code, 'workflow_already_running')

  await waitRun(started.runId, (r) => r.status !== 'running')
  await json(`${base}/workflows/runs/${started.runId}/cancel`, 'POST')
  await rt.workflowRunner.wait(started.runId)

  // 5. 轮换令牌后旧令牌 404，新令牌生效；停用工作流后新令牌也 404；超大请求体 413
  const rotated = await (await json(`${base}/workflows/${wf.id}/rotate-token`, 'POST', {})).json()
  const nextToken = rotated.trigger.token as string
  assert.notEqual(nextToken, token)
  assert.equal((await app.request(`/api/webhooks/${token}`, { method: 'POST', body: '{}' })).status, 404)

  const hugeRes = await app.request(`/api/webhooks/${nextToken}`, {
    method: 'POST',
    body: 'x'.repeat(300 * 1024),
  })
  assert.equal(hugeRes.status, 413)

  await json(`${base}/workflows/${wf.id}`, 'PUT', { enabled: false })
  assert.equal((await app.request(`/api/webhooks/${nextToken}`, { method: 'POST', body: '{}' })).status, 404)
})
