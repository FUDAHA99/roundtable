import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runGit } from '@roundtable/core/review/git'
import type { PromptBuilders } from '@roundtable/core/engine/room-engine'
import type { LlmClient } from '@roundtable/core/llm'
import { companyApp } from './helpers/company-app.js'

const prompts: PromptBuilders = {
  persona: (p) => `SYS ${p.name}`,
  convergence: (p) => `CONV ${p.name}`,
  history: (m) => m.map((x) => x.content).join('\n'),
}

/** 假 LLM：每次发言返回固定文本，可挂起等 abort */
function fakeLlm(mode: 'fast' | 'hang'): LlmClient {
  return {
    async chatJson() {
      throw new Error('no')
    },
    async chatText() {
      throw new Error('no')
    },
    async ping() {},
    async chatStream(req) {
      if (mode === 'hang') {
        await new Promise<void>((_, reject) => req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
      }
      req.onDelta('好')
      return { text: '好的', model: 'fake' }
    },
  }
}

async function ctx(mode: 'fast' | 'hang' = 'fast') {
  const h = await companyApp({ llm: fakeLlm(mode), prompts, retryDelayMs: 0 })
  return { app: h.app, data: h.data, engine: h.engine, req: h.req, json: h.json, dir: h.dir, base: h.base }
}

test('公司档案读写；岗位与模板已预置并可 CRUD', async () => {
  const { req, json } = await ctx()
  assert.deepEqual(await (await req('/api/company')).json(), { text: '' })
  const put = await json('/api/company', 'PUT', { text: '# 圆桌科技' })
  assert.deepEqual(await put.json(), { text: '# 圆桌科技' })

  const personas = (await (await req('/api/personas')).json()).personas as Array<{ id: string }>
  assert.equal(personas.length, 14)
  const created = await json('/api/personas', 'POST', { name: '小明', title: '实习生', department: 'engineering' })
  assert.equal(created.status, 201)
  const p = await created.json()
  assert.equal(p.authority, 'advise', '缺省值补上')
  const upd = await json(`/api/personas/${p.id}`, 'PUT', { title: '高级实习生' })
  assert.equal((await upd.json()).title, '高级实习生')
  assert.equal((await json(`/api/personas/${p.id}`, 'DELETE')).status, 200)
  assert.equal((await req(`/api/personas/${p.id}`)).status, 404)
  const bad = await json('/api/personas', 'POST', { name: '', title: 'x', department: 'engineering' })
  assert.equal(bad.status, 400)
  assert.match((await bad.json()).message, /称呼不能为空/)

  const templates = (await (await req('/api/templates')).json()).templates as Array<{ id: string; builtin: boolean }>
  assert.equal(templates.length, 5)
  assert.ok(templates.every((t) => t.builtin))
})

test('房间：从模板创建带阵容与主持/拍板；校验岗位存在与主持人在阵容；更新与删除', async () => {
  const { req, json } = await ctx()
  const res = await json('/api/rooms', 'POST', { title: '支付方案', topic: '回调幂等', templateId: 'dev_squad', budget: { rounds: 1 } })
  assert.equal(res.status, 201)
  const room = await res.json()
  assert.deepEqual(room.personaIds, ['pm', 'product', 'architect', 'backend', 'frontend', 'qa'])
  assert.equal(room.moderatorPersonaId, 'pm')
  assert.equal(room.deciderPersonaId, 'product')
  assert.equal(room.mode, 'moderator')
  assert.equal(room.budget.rounds, 1)
  assert.equal(room.budget.maxSteps, 24)
  assert.equal(room.status, 'idle')

  const missing = await json('/api/rooms', 'POST', { title: 'x', personaIds: ['nope'] })
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).code, 'persona_not_found')
  const badMod = await json('/api/rooms', 'POST', { title: 'x', personaIds: ['pm'], moderatorPersonaId: 'ceo' })
  assert.equal((await badMod.json()).code, 'moderator_not_in_roster')
  const badTemplate = await json('/api/rooms', 'POST', { title: 'x', templateId: 'nope' })
  assert.equal((await badTemplate.json()).code, 'template_not_found')

  const upd = await json(`/api/rooms/${room.id}`, 'PUT', { title: '支付方案 v2', deciderPersonaId: null, mode: 'round_robin' })
  const updated = await upd.json()
  assert.equal(updated.title, '支付方案 v2')
  assert.equal(updated.deciderPersonaId, undefined)
  assert.equal(updated.mode, 'round_robin')
  assert.equal(((await (await req('/api/rooms')).json()).rooms as unknown[]).length, 1)
  assert.equal((await json(`/api/rooms/${room.id}`, 'DELETE')).status, 200)
  assert.equal((await req(`/api/rooms/${room.id}`)).status, 404)
})

test('工作区绑定：目录不存在 400；存在时记录 isGit；null 解绑', async () => {
  const { json, dir } = await ctx()
  const room = await (await json('/api/rooms', 'POST', { title: 'x', personaIds: ['pm'] })).json()
  const bad = await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: join(dir, 'nope') })
  assert.equal(bad.status, 400)
  assert.equal((await bad.json()).code, 'workspace_not_found')
  const ok = await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: dir })
  assert.deepEqual(await ok.json(), { workspace: { path: dir, isGit: false } })
  const off = await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: null })
  assert.deepEqual(await off.json(), { workspace: null })
})

test('讨论控制：start 202 带 turnId，跑完后消息可读、turns 有结束原因；空阵容 400；重复 start 409', async () => {
  const { req, json, engine } = await ctx()
  const room = await (
    await json('/api/rooms', 'POST', { title: 'x', personaIds: ['backend', 'qa'], mode: 'round_robin', budget: { rounds: 1 } })
  ).json()
  const empty = await (await json('/api/rooms', 'POST', { title: 'e', personaIds: [] })).json()
  assert.equal((await json(`/api/rooms/${empty.id}/engine/start`, 'POST')).status, 400)

  const ended = new Promise<void>((resolve) => engine.on('turn_end', () => resolve()))
  const start = await json(`/api/rooms/${room.id}/engine/start`, 'POST')
  assert.equal(start.status, 202)
  const { turnId } = await start.json()
  assert.ok(turnId)
  await ended
  const msgs = (await (await req(`/api/rooms/${room.id}/messages?afterSeq=0`)).json()).messages as Array<{
    senderName: string
    content: string
  }>
  assert.deepEqual(
    msgs.map((m) => m.senderName),
    ['老赵', '何静'],
  )
  const turns = (await (await req(`/api/rooms/${room.id}/turns`)).json()).turns as Array<{ id: string; endReason: string }>
  assert.equal(turns[0].id, turnId)
  assert.equal(turns[0].endReason, 'converged')
  assert.equal((await json(`/api/rooms/${room.id}/engine/pause`, 'POST')).status, 409, '没在跑时 pause 409')
})

test('讨论控制：运行中 pause/resume/interject/stop；运行中不能改阵容或删房间', async () => {
  const { json, engine } = await ctx('hang')
  const room = await (await json('/api/rooms', 'POST', { title: 'x', personaIds: ['backend', 'qa'], mode: 'round_robin' })).json()
  const running = new Promise<void>((resolve) => engine.on('status', (e) => e.status === 'running' && resolve()))
  const start = await json(`/api/rooms/${room.id}/engine/start`, 'POST')
  assert.equal(start.status, 202)
  await running
  assert.equal((await json(`/api/rooms/${room.id}/engine/start`, 'POST')).status, 409)
  assert.equal((await json(`/api/rooms/${room.id}`, 'PUT', { personaIds: ['pm'] })).status, 409)
  assert.equal((await json(`/api/rooms/${room.id}`, 'DELETE')).status, 409)

  const inter = await json(`/api/rooms/${room.id}/engine/interject`, 'POST', { text: '等一下' })
  assert.equal(inter.status, 201)
  assert.equal((await inter.json()).message.content, '等一下')
  assert.equal((await json(`/api/rooms/${room.id}/engine/pause`, 'POST')).status, 200)
  assert.equal((await json(`/api/rooms/${room.id}/engine/resume`, 'POST')).status, 200)
  assert.equal((await json(`/api/rooms/${room.id}/engine/converge`, 'POST')).status, 200)
  const ended = new Promise<void>((resolve) => engine.on('turn_end', () => resolve()))
  assert.equal((await json(`/api/rooms/${room.id}/engine/stop`, 'POST')).status, 200)
  await ended
  assert.equal(engine.isRunning(room.id), false)
})

test('讨论控制：没配讨论模型时 start / resume 409 llm_not_configured，暂停中插话只记录不自动继续', async () => {
  let ready = false
  const h = await companyApp({ llm: fakeLlm('hang'), prompts, retryDelayMs: 0, llmReady: async () => ready })
  const { json, req, engine } = h
  const room = await (await json('/api/rooms', 'POST', { title: 'x', personaIds: ['backend', 'qa'], mode: 'round_robin' })).json()

  const refused = await json(`/api/rooms/${room.id}/engine/start`, 'POST')
  assert.equal(refused.status, 409)
  assert.equal((await refused.json()).code, 'llm_not_configured')
  assert.equal(engine.isRunning(room.id), false, '被拒后不应开跑')
  assert.equal((await (await req(`/api/rooms/${room.id}`)).json()).status, 'idle')

  ready = true
  const running = new Promise<void>((resolve) => engine.on('status', (e) => e.status === 'running' && resolve()))
  assert.equal((await json(`/api/rooms/${room.id}/engine/start`, 'POST')).status, 202)
  await running
  assert.equal((await json(`/api/rooms/${room.id}/engine/pause`, 'POST')).status, 200)

  ready = false
  const resume = await json(`/api/rooms/${room.id}/engine/resume`, 'POST')
  assert.equal(resume.status, 409)
  assert.equal((await resume.json()).code, 'llm_not_configured')
  const inter = await json(`/api/rooms/${room.id}/engine/interject`, 'POST', { text: '补一句' })
  assert.equal(inter.status, 201, '插话照常记录')
  assert.equal((await (await req(`/api/rooms/${room.id}`)).json()).status, 'paused', '没配模型时插话不自动继续')

  ready = true
  assert.equal((await json(`/api/rooms/${room.id}/engine/resume`, 'POST')).status, 200)
  const ended = new Promise<void>((resolve) => engine.on('turn_end', () => resolve()))
  assert.equal((await json(`/api/rooms/${room.id}/engine/stop`, 'POST')).status, 200)
  await ended
})

test('工作区绑定：init: true 把普通目录初始化成 Git 仓库（带一次初始提交），已是仓库时不动历史', async () => {
  const { json } = await ctx()
  const room = await (await json('/api/rooms', 'POST', { title: 'x', personaIds: ['pm'] })).json()
  const plain = await mkdtemp(join(tmpdir(), 'rt-bind-init-'))
  const res = await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: plain, init: true })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { workspace: { path: plain, isGit: true } })
  assert.equal(await runGit(plain, ['rev-list', '--count', 'HEAD']), '1')
  const again = await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: plain, init: true })
  assert.equal(again.status, 200)
  assert.equal(await runGit(plain, ['rev-list', '--count', 'HEAD']), '1', '重复初始化不加提交')
})

test('工作区绑定 init：有文件的目录 400 workspace_not_empty 且不留 .git；还没提交的空仓库补提交；在别的仓库里面 400 并给出上层路径', async () => {
  const { json } = await ctx()
  const room = await (await json('/api/rooms', 'POST', { title: 'x', personaIds: ['pm'] })).json()

  const project = await mkdtemp(join(tmpdir(), 'rt-bind-project-'))
  await writeFile(join(project, 'index.js'), 'console.log(1)\n')
  const full = await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: project, init: true })
  assert.equal(full.status, 400)
  const fullBody = await full.json()
  assert.equal(fullBody.code, 'workspace_not_empty')
  assert.match(fullBody.message, /index\.js/)
  assert.match(fullBody.message, /git init/)
  assert.equal(
    await runGit(project, ['rev-parse', '--git-dir']).then(
      () => 'repo',
      () => 'none',
    ),
    'none',
    '拒绝时不留下 .git',
  )

  const unborn = await mkdtemp(join(tmpdir(), 'rt-bind-unborn-'))
  await runGit(unborn, ['init', '-q'])
  const res = await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: unborn, init: true })
  assert.deepEqual(await res.json(), { workspace: { path: unborn, isGit: true } })
  assert.equal(await runGit(unborn, ['rev-list', '--count', 'HEAD']), '1')

  const child = join(unborn, 'sub')
  await mkdir(child)
  const nested = await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: child, init: true })
  assert.equal(nested.status, 400)
  const body = await nested.json()
  assert.equal(body.code, 'workspace_inside_repo')
  assert.match(body.message, /另一个 Git 仓库/)
})

test('工作区绑定：存规范化的绝对路径；Windows 上过长路径初始化时 400 workspace_path_too_long', async () => {
  const { json } = await ctx()
  const room = await (await json('/api/rooms', 'POST', { title: 'x', personaIds: ['pm'] })).json()
  const dir = await mkdtemp(join(tmpdir(), 'rt-bind-norm-'))
  const messy = `${dir}${process.platform === 'win32' ? '\\.\\' : '/./'}`
  const res = await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: messy })
  assert.deepEqual(await res.json(), { workspace: { path: dir, isGit: false } })

  if (process.platform === 'win32') {
    let long = dir
    while (long.length <= 210) long = join(long, 'deep-folder-name')
    await mkdir(long, { recursive: true })
    const tooLong = await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: long, init: true })
    assert.equal(tooLong.status, 400)
    assert.equal((await tooLong.json()).code, 'workspace_path_too_long')
  }
})
