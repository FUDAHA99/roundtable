import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { LlmClient } from '@roundtable/core/llm'
import { companyApp } from './helpers/company-app.js'

test('v1.2 服务端路由：工作区质检预设探测、无工作区岗位直出任务入队、交付文档归档知识库、AI 预审与批量合并', async () => {
  const fakeLlm: LlmClient = {
    async chatJson(schema) {
      return schema.parse({
        verdict: 'approve',
        summary: '方案与决议完全一致，指标量化清晰，建议采纳归档。',
        highlights: ['明确了年付 8 折与退款规则'],
        concerns: [],
      })
    },
    async chatText() {
      return 'ok'
    },
    async chatStream() {
      return { text: '# 交付文档', model: 'm' }
    },
    async ping() {},
  }

  const { json, base, rt } = await companyApp({ llm: fakeLlm })
  const templates = ((await (await json(`${base}/templates`, 'GET')).json()) as { templates: Array<{ id: string }> }).templates

  // 1. 创建无工作区房间：验证 codex 被拒而 builtin 允许入队
  const roomNoWs = (await (
    await json(`${base}/rooms`, 'POST', {
      title: '纯商业策划房',
      topic: '市场推广规划',
      templateId: templates[0]!.id,
    })
  ).json()) as { id: string }

  const rejectCliRes = await json(`${base}/rooms/${roomNoWs.id}/tasks`, 'POST', {
    items: [{ title: '改代码', executor: 'codex' }],
  })
  assert.equal(rejectCliRes.status, 400)
  assert.equal(((await rejectCliRes.json()) as { code: string }).code, 'workspace_required')

  // 手工落盘一个待审阅的 builtin 交付物任务，验证 AI 预审、一键归档知识库与批量合并
  await rt.tasks.saveTask({
    id: 't-doc-1',
    roomId: roomNoWs.id,
    title: '撰写 Q1 增长推广方案',
    description: '包含渠道预算与 ROI 测算',
    executor: 'builtin',
    policy: 'sandbox',
    status: 'needs_review',
    inPlace: true,
    runs: ['run-doc-1'],
    result: {
      summary: '已完成 Q1 增长推广方案',
      diffStat: { files: 1, insertions: 12, deletions: 0 },
      changedFiles: ['q1-growth.md'],
      exitCode: 0,
      durationMs: 1200,
      deliverable: {
        path: '',
        content: '# Q1 增长推广方案\n\n- 渠道：独立开发者社区\n- 年付 8 折限时活动',
      },
    },
    createdAt: '2026-12-23T08:00:00.000Z',
    updatedAt: '2026-12-23T08:01:00.000Z',
  })

  // 2. 触发岗位 AI 交叉预审
  const aiRevRes = await json(`${base}/tasks/t-doc-1/ai-review`, 'POST', {})
  assert.equal(aiRevRes.status, 200)
  const aiRevBody = (await aiRevRes.json()) as { aiReview: { verdict: string; summary: string } }
  assert.equal(aiRevBody.aiReview.verdict, 'approve')

  // 3. 将交付文档一键归档进公司知识库（连续归档两次应原地更新同一 sourceId）
  const archRes1 = await json(`${base}/tasks/t-doc-1/archive-knowledge`, 'POST')
  assert.equal(archRes1.status, 200)
  const archBody1 = (await archRes1.json()) as { sourceId: string }
  assert.ok(archBody1.sourceId)

  const archRes2 = await json(`${base}/tasks/t-doc-1/archive-knowledge`, 'POST')
  assert.equal(archRes2.status, 200)
  const archBody2 = (await archRes2.json()) as { sourceId: string }
  assert.equal(archBody2.sourceId, archBody1.sourceId, '重复归档应更新同一知识源而非重复创建')

  // 4. 批量拓扑合并（无工作区的 builtin 待审阅任务也可一键采纳）
  const batchRes = await json(`${base}/rooms/${roomNoWs.id}/tasks/batch-merge`, 'POST', {})
  assert.equal(batchRes.status, 200)
  const batchBody = (await batchRes.json()) as { merged: Array<{ task: { id: string; status: string } }> }
  assert.equal(batchBody.merged.length, 1)
  assert.equal(batchBody.merged[0]?.task.status, 'merged')

  // 5. 工作区绑定保存 verifyCommand 与探测预设命令
  const wsDir = await mkdtemp(join(tmpdir(), 'rt-ws-presets-'))
  await writeFile(
    join(wsDir, 'package.json'),
    JSON.stringify({ name: 'ws-test', scripts: { typecheck: 'tsc --noEmit', test: 'node --test' } }),
    'utf8',
  )
  const bindRes = await json(`${base}/rooms/${roomNoWs.id}/workspace`, 'POST', {
    path: wsDir,
    verifyCommand: 'npm run typecheck && npm test',
    autoVerify: true,
  })
  assert.equal(bindRes.status, 200)
  const bindBody = (await bindRes.json()) as { workspace: { verifyCommand?: string; autoVerify?: boolean } }
  assert.equal(bindBody.workspace.verifyCommand, 'npm run typecheck && npm test')
  assert.equal(bindBody.workspace.autoVerify, true)

  const presetsRes = await json(`${base}/rooms/${roomNoWs.id}/workspace/verify-presets`, 'GET')
  assert.equal(presetsRes.status, 200)
  const presetsBody = (await presetsRes.json()) as { commands: string[] }
  assert.ok(presetsBody.commands.includes('npm run typecheck && npm test'))
})
