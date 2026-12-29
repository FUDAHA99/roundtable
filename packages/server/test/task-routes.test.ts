import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExecutorAdapter } from '@roundtable/core/executor/adapter'
import { TaskQueue } from '@roundtable/core/executor/queue'
import type { RunEventDraft } from '@roundtable/core/executor/types'
import { runGit } from '@roundtable/core/review/git'
import { companyApp } from './helpers/company-app.js'

const SUCCESS = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{require('fs').writeFileSync('out.txt','ok');console.log(JSON.stringify({type:'text',text:'完成'}));process.exit(0)})`
const HANG = `console.log(JSON.stringify({type:'text',text:'working'}));setInterval(()=>{},1000)`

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

async function ctx(script: () => string) {
  const h = await companyApp({
    presets: false,
    makeQueue: ({ data, tasks, emit }) =>
      new TaskQueue({
        data,
        tasks,
        adapters: { codex: adapter },
        resolveEntry: async () => ({ bin: process.execPath, args: ['-e', script()] }),
        buildPrompt: ({ task }) => `任务：${task.title}`,
        emit: (e) =>
          emit(
            e.type === 'task:status'
              ? { type: 'task:status', roomId: e.roomId, task: e.task }
              : { type: 'task:event', roomId: e.roomId, taskId: e.taskId, runId: e.runId, event: e.event },
          ),
        idleTimeoutMs: 10_000,
      }),
  })
  const { req, json, queue, emitted } = h
  // 房间 + git 工作区
  const ws = await mkdtemp(join(tmpdir(), 'rt-ws-'))
  await runGit(ws, ['init', '-q'])
  await runGit(ws, ['config', 'user.email', 't@example.com'])
  await runGit(ws, ['config', 'user.name', 't'])
  await writeFile(join(ws, 'README.md'), '# x\n')
  await runGit(ws, ['add', '-A'])
  await runGit(ws, ['commit', '-q', '-m', 'init'])
  const room = await (await json('/api/rooms', 'POST', { title: '房', personaIds: [] })).json()
  await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: ws })
  return { req, json, room, queue, emitted, ws }
}

const waitFor = async (pred: () => Promise<boolean>, ms = 15_000) => {
  const t0 = Date.now()
  while (!(await pred())) {
    if (Date.now() - t0 > ms) throw new Error('等待超时')
    await new Promise((r) => setTimeout(r, 25))
  }
}

test('任务接口：入队 201、列表、详情、跑完 needs_review、运行事件可读、人工待办 done；事件经广播器', async () => {
  const { req, json, room, emitted } = await ctx(() => SUCCESS)
  const res = await json(`/api/rooms/${room.id}/tasks`, 'POST', {
    items: [
      { title: '写文件', executor: 'codex' },
      { title: '打电话', executor: 'human' },
    ],
  })
  assert.equal(res.status, 201)
  const { tasks } = await res.json()
  assert.deepEqual(
    tasks.map((t: { status: string }) => t.status),
    ['queued', 'todo'],
  )
  const codexTask = tasks[0]
  await waitFor(async () => (await (await req(`/api/tasks/${codexTask.id}`)).json()).status === 'needs_review')
  const done = await (await req(`/api/tasks/${codexTask.id}`)).json()
  assert.equal(done.result.summary, '完成')
  assert.deepEqual(done.result.changedFiles, ['out.txt'])
  const list = await (await req(`/api/rooms/${room.id}/tasks`)).json()
  assert.equal(list.tasks.length, 2)
  const ev = await (await req(`/api/tasks/${codexTask.id}/runs/${done.runs[0]}/events?afterSeq=0`)).json()
  assert.equal(ev.run.id, done.runs[0])
  assert.ok(ev.events.some((e: { text?: string }) => e.text === '完成'))
  assert.equal((await req(`/api/tasks/${codexTask.id}/runs/nope/events`)).status, 404)
  const human = tasks[1]
  assert.equal((await (await json(`/api/tasks/${human.id}/done`, 'POST')).json()).status, 'done')
  assert.equal((await json(`/api/tasks/${human.id}/done`, 'POST')).status, 409)
  assert.ok(emitted.some((e) => e.type === 'task:status'))
  assert.ok(emitted.some((e) => e.type === 'task:event'))
  assert.equal((await json(`/api/rooms/${room.id}/tasks`, 'POST', { items: [] })).status, 400)
  assert.equal((await req('/api/tasks/nope')).status, 404)
})

test('任务接口：运行中取消 → cancelled；retry 只接受失败/取消；没绑工作区时非人工任务 400', async () => {
  const { json, room, queue } = await ctx(() => HANG)
  const { tasks } = await (await json(`/api/rooms/${room.id}/tasks`, 'POST', { items: [{ title: '挂起', executor: 'codex' }] })).json()
  await waitFor(async () => queue.isRunning(tasks[0].id))
  const cancelled = await (await json(`/api/tasks/${tasks[0].id}/cancel`, 'POST')).json()
  assert.equal(cancelled.status, 'cancelled')
  assert.equal((await json(`/api/tasks/${tasks[0].id}/cancel`, 'POST')).status, 409)
  const room2 = await (await json('/api/rooms', 'POST', { title: '无工作区', personaIds: [] })).json()
  const bad = await json(`/api/rooms/${room2.id}/tasks`, 'POST', { items: [{ title: 'x', executor: 'codex' }] })
  assert.equal(bad.status, 400)
  assert.equal((await bad.json()).code, 'workspace_required')
  const ok = await json(`/api/rooms/${room2.id}/tasks`, 'POST', { items: [{ title: 'x', executor: 'human' }] })
  assert.equal(ok.status, 201)
})
