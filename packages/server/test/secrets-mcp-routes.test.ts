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

test('密钥接口：只写不读、名字校验、删除；MCP 接口：增改删、插件项不可删', async () => {
  const { req, json, base } = await companyApp()
  assert.deepEqual(await (await req(`${base}/secrets`)).json(), { secrets: [], encrypted: false })
  const put = await json(`${base}/secrets/STRIPE_KEY`, 'PUT', { value: 'sk_test_123456' })
  assert.equal(put.status, 200)
  const meta = await put.json()
  assert.equal(meta.name, 'STRIPE_KEY')
  assert.ok(meta.updatedAt)
  assert.equal(JSON.stringify(await (await req(`${base}/secrets`)).json()).includes('sk_test'), false, '值永不回显')
  assert.equal((await json(`${base}/secrets/lower`, 'PUT', { value: 'x' })).status, 400)
  assert.equal((await json(`${base}/secrets/OK_NAME`, 'PUT', { value: '' })).status, 400)
  assert.equal((await json(`${base}/secrets/NOPE`, 'DELETE')).status, 404)
  assert.deepEqual(await (await json(`${base}/secrets/STRIPE_KEY`, 'DELETE')).json(), { ok: true })
  assert.deepEqual((await (await req(`${base}/secrets`)).json()).secrets, [])

  assert.deepEqual(await (await req(`${base}/mcp`)).json(), { servers: [] })
  const created = await json(`${base}/mcp`, 'POST', {
    name: '数据库',
    command: 'npx',
    args: ['-y', 'db-mcp'],
    env: { DB_URL: '$secret:DB_URL' },
  })
  assert.equal(created.status, 201)
  const server = await created.json()
  assert.equal(server.enabled, true)
  const updated = await (await json(`${base}/mcp/${server.id}`, 'PUT', { enabled: false, name: '库' })).json()
  assert.equal(updated.enabled, false)
  assert.equal(updated.name, '库')
  assert.equal((await json(`${base}/mcp`, 'POST', { name: '', command: 'x' })).status, 400)
  assert.equal((await json(`${base}/mcp/nope`, 'PUT', { name: 'x' })).status, 404)
  assert.deepEqual(await (await json(`${base}/mcp/${server.id}`, 'DELETE')).json(), { ok: true })
  assert.equal((await json(`${base}/mcp/${server.id}`, 'DELETE')).status, 404)
})

const ASK = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{ if (s.includes('我的回答')) { console.log(JSON.stringify({type:'text',text:'done'})); require('fs').writeFileSync('a.txt','1'); process.exit(0) } console.log(JSON.stringify({type:'text',text:'【需要你回答】\\n数据库用哪个？'})); process.exit(0) })`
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

test('求助接口：任务停在 needs_input，POST answer 续跑到 needs_review；非等待状态 409', async () => {
  const { req, json, base } = await companyApp({
    presets: false,
    makeQueue: ({ data, tasks, emit, secrets, mcp }) =>
      new TaskQueue({
        data,
        tasks,
        adapters: { codex: adapter },
        resolveEntry: async () => ({ bin: process.execPath, args: ['-e', ASK] }),
        buildPrompt: ({ task, instruction }) => `${task.title}\n${instruction ?? ''}`,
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
  const ws = await mkdtemp(join(tmpdir(), 'rt-ws-ans-'))
  await runGit(ws, ['init', '-q'])
  await runGit(ws, ['config', 'user.email', 't@example.com'])
  await runGit(ws, ['config', 'user.name', 't'])
  await writeFile(join(ws, 'README.md'), '# x\n')
  await runGit(ws, ['add', '-A'])
  await runGit(ws, ['commit', '-q', '-m', 'init'])
  const room = await (await json(`${base}/rooms`, 'POST', { title: '房', personaIds: [] })).json()
  await json(`${base}/rooms/${room.id}/workspace`, 'POST', { path: ws })
  const { tasks } = await (await json(`${base}/rooms/${room.id}/tasks`, 'POST', { items: [{ title: '接库', executor: 'codex' }] })).json()
  const id = tasks[0].id as string
  const waitFor = async (statuses: string[]) => {
    const t0 = Date.now()
    for (;;) {
      const t = await (await req(`${base}/tasks/${id}`)).json()
      if (statuses.includes(t.status)) return t
      if (Date.now() - t0 > 15_000) throw new Error(`等待超时：${t.status}`)
      await new Promise((r) => setTimeout(r, 25))
    }
  }
  const asked = await waitFor(['needs_input', 'failed', 'needs_review'])
  assert.equal(asked.status, 'needs_input')
  assert.equal(asked.result.questions, '数据库用哪个？')
  assert.equal((await json(`${base}/tasks/${id}/answer`, 'POST', { answer: '' })).status, 400)
  const answered = await json(`${base}/tasks/${id}/answer`, 'POST', { answer: 'Postgres' })
  assert.equal(answered.status, 200)
  assert.equal((await answered.json()).status, 'queued')
  const done = await waitFor(['needs_review', 'failed'])
  assert.equal(done.status, 'needs_review')
  const again = await json(`${base}/tasks/${id}/answer`, 'POST', { answer: 'x' })
  assert.equal(again.status, 409)
  assert.equal((await again.json()).code, 'answer_failed')
  assert.equal((await json(`${base}/tasks/nope/answer`, 'POST', { answer: 'x' })).status, 404)
})
