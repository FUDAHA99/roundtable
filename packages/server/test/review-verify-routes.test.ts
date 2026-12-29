import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { companyApp } from './helpers/company-app.js'

test('review verify 路由：在任务隔离分支运行命令并返回通过/未通过，拦截原地与已完成任务', async () => {
  const { json, base, rt } = await companyApp()
  const wt = await mkdtemp(join(tmpdir(), 'rt-review-verify-route-'))
  try {
    await writeFile(join(wt, 'ok.mjs'), 'console.log("all 8 tests passed")\n', 'utf8')
    await writeFile(join(wt, 'bad.mjs'), 'console.error("TS2322 type mismatch"); process.exit(1)\n', 'utf8')

    const templates = (await (await json(`${base}/templates`, 'GET')).json()).templates as Array<{ id: string }>
    const room = await (
      await json(`${base}/rooms`, 'POST', {
        title: '审阅验证测试房',
        topic: '验证命令路由',
        templateId: templates[0]!.id,
      })
    ).json()

    await rt.tasks.saveTask({
      id: 't-iso',
      roomId: room.id,
      title: '重构鉴权中间件',
      description: '',
      executor: 'claude',
      policy: 'sandbox',
      status: 'needs_review',
      inPlace: false,
      worktreePath: wt,
      branch: 'roundtable/t-iso',
      runs: ['r1'],
      createdAt: '2026-12-04T01:00:00.000Z',
      updatedAt: '2026-12-04T01:05:00.000Z',
    })

    const okRes = await json(`${base}/tasks/t-iso/verify`, 'POST', { command: 'node ok.mjs' })
    assert.equal(okRes.status, 200)
    const okBody = await okRes.json()
    assert.equal(okBody.ok, true)
    assert.match(okBody.output, /all 8 tests passed/)

    const badRes = await json(`${base}/tasks/t-iso/verify`, 'POST', { command: 'node bad.mjs' })
    assert.equal(badRes.status, 200)
    const badBody = await badRes.json()
    assert.equal(badBody.ok, false)
    assert.equal(badBody.exitCode, 1)
    assert.match(badBody.output, /TS2322/)

    await rt.tasks.saveTask({
      id: 't-inplace',
      roomId: room.id,
      title: '原地任务',
      description: '',
      executor: 'claude',
      policy: 'sandbox',
      status: 'needs_review',
      inPlace: true,
      runs: [],
      createdAt: '2026-12-04T01:00:00.000Z',
      updatedAt: '2026-12-04T01:05:00.000Z',
    })
    const inPlaceRes = await json(`${base}/tasks/t-inplace/verify`, 'POST', { command: 'node ok.mjs' })
    assert.equal(inPlaceRes.status, 400)
    assert.equal((await inPlaceRes.json()).code, 'in_place')

    await rt.tasks.saveTask({
      id: 't-merged',
      roomId: room.id,
      title: '已合并任务',
      description: '',
      executor: 'claude',
      policy: 'sandbox',
      status: 'merged',
      inPlace: false,
      runs: [],
      createdAt: '2026-12-04T01:00:00.000Z',
      updatedAt: '2026-12-04T01:05:00.000Z',
    })
    const mergedRes = await json(`${base}/tasks/t-merged/verify`, 'POST', { command: 'node ok.mjs' })
    assert.equal(mergedRes.status, 409)
    assert.equal((await mergedRes.json()).code, 'not_reviewable')
  } finally {
    await rm(wt, { recursive: true, force: true })
  }
})
