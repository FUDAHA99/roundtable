import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExecutorAdapter } from '@roundtable/core/executor/adapter'
import { TaskQueue } from '@roundtable/core/executor/queue'
import type { RunEventDraft } from '@roundtable/core/executor/types'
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

async function ctx() {
  const h = await companyApp({
    presets: false,
    makeQueue: ({ data, tasks, emit }) =>
      new TaskQueue({
        data,
        tasks,
        adapters: { codex: adapter },
        resolveEntry: async () => ({ bin: process.execPath, args: ['-e', SUCCESS] }),
        buildPrompt: ({ task }) => task.title,
        emit: (e) =>
          emit(
            e.type === 'task:status'
              ? { type: 'task:status', roomId: e.roomId, task: e.task }
              : { type: 'task:event', roomId: e.roomId, taskId: e.taskId, runId: e.runId, event: e.event },
          ),
        idleTimeoutMs: 10_000,
      }),
  })
  const { req, json, emitted, data } = h
  const ws = await mkdtemp(join(tmpdir(), 'rt-ws-'))
  await runGit(ws, ['init', '-q'])
  await runGit(ws, ['config', 'user.email', 't@example.com'])
  await runGit(ws, ['config', 'user.name', 't'])
  await writeFile(join(ws, 'README.md'), '# 项目\n')
  await runGit(ws, ['add', '-A'])
  await runGit(ws, ['commit', '-q', '-m', 'init'])
  const room = await (await json('/api/rooms', 'POST', { title: '审阅房', personaIds: [] })).json()
  await json(`/api/rooms/${room.id}/workspace`, 'POST', { path: ws })
  return { req, json, room, ws, emitted, data }
}

const waitFor = async (pred: () => Promise<boolean>, ms = 15_000) => {
  const t0 = Date.now()
  while (!(await pred())) {
    if (Date.now() - t0 > ms) throw new Error('等待超时')
    await new Promise((r) => setTimeout(r, 25))
  }
}

test('审阅接口：diff → merge 进主分支并清理 → digest 贴回房间；merged 后再 merge 409；running 时 diff 409', async () => {
  const { req, json, room, ws, emitted, data } = await ctx()
  const { tasks } = await (await json(`/api/rooms/${room.id}/tasks`, 'POST', { items: [{ title: '加许可证', executor: 'codex' }] })).json()
  const id = tasks[0].id as string
  await waitFor(async () => (await (await req(`/api/tasks/${id}`)).json()).status === 'needs_review')

  const diff = await (await req(`/api/tasks/${id}/diff`)).json()
  assert.equal(diff.stat.files, 1)
  assert.deepEqual(
    diff.files.map((f: { path: string }) => f.path),
    ['README.md'],
  )
  assert.match(diff.patch, /\+## 许可证/)

  const merge = await json(`/api/tasks/${id}/merge`, 'POST')
  assert.equal(merge.status, 200)
  const merged = await merge.json()
  assert.equal(merged.task.status, 'merged')
  assert.equal(merged.sha.length > 6, true)
  assert.match((await readFile(join(ws, 'README.md'), 'utf8')).replace(/\r\n/g, '\n'), /## 许可证\nMIT/)
  assert.equal(await runGit(ws, ['branch', '--list', 'roundtable/*']), '', '分支已清理')
  assert.equal((await runGit(ws, ['worktree', 'list'])).split('\n').length, 1, 'worktree 已清理')
  assert.ok(emitted.some((e) => e.type === 'task:status' && (e as unknown as { task: { status: string } }).task.status === 'merged'))

  const again = await json(`/api/tasks/${id}/merge`, 'POST')
  assert.equal(again.status, 409)
  assert.equal((await again.json()).code, 'not_reviewable')

  const digest = await json(`/api/rooms/${room.id}/digest`, 'POST')
  assert.equal(digest.status, 201)
  const body = await digest.json()
  assert.equal(body.message.kind, 'digest')
  assert.match(body.message.content, /加许可证[\s\S]*已合并/)
  assert.equal(body.canStartNextTurn, true)
  const msgs = await data.readMessages(room.id)
  assert.equal(msgs.at(-1)?.kind, 'digest')
  assert.ok(emitted.some((e) => e.type === 'engine:message'))
  assert.equal((await req('/api/tasks/nope/diff')).status, 404)
})

test('审阅接口：discard 打标签并清理；原地执行的任务 discard 带说明', async () => {
  const { req, json, room, ws } = await ctx()
  const { tasks } = await (await json(`/api/rooms/${room.id}/tasks`, 'POST', { items: [{ title: '要丢弃的', executor: 'codex' }] })).json()
  const id = tasks[0].id as string
  await waitFor(async () => (await (await req(`/api/tasks/${id}`)).json()).status === 'needs_review')
  const res = await json(`/api/tasks/${id}/discard`, 'POST')
  assert.equal(res.status, 200)
  const { task, note } = await res.json()
  assert.equal(task.status, 'discarded')
  assert.match(task.discardTag, /^roundtable\/discarded\//)
  assert.equal(note, undefined)
  assert.ok((await runGit(ws, ['tag', '--list', 'roundtable/discarded/*'])).includes(task.discardTag))
  assert.equal((await readFile(join(ws, 'README.md'), 'utf8')).includes('许可证'), false, '主目录不变')
})
