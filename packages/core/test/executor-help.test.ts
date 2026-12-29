import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExecutorAdapter } from '../src/executor/adapter.js'
import { TaskQueue, type QueueEvent } from '../src/executor/queue.js'
import type { RunEventDraft } from '../src/executor/types.js'
import { runGit } from '../src/review/git.js'
import { DataDir } from '../src/store/data-dir.js'
import { TaskStore } from '../src/store/task-store.js'

const at = '2026-09-30T08:00:00.000Z'

/** 第一次跑：读完提示词后停下来提问；第二次跑：提示词里带着回答就把它写进文件并完成 */
const ASK_THEN_DO = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
  if (s.includes('我的回答')) { require('fs').writeFileSync('answer.txt', s.split('我的回答：')[1].split('\\n')[1]); console.log(JSON.stringify({type:'text',text:'按你的回答做完了'})); process.exit(0) }
  console.log(JSON.stringify({type:'text',text:'【需要你回答】\\n1. 用哪个数据库？\\n2. 要不要兼容旧接口？'})); process.exit(0)
})`
/** 把注入的密钥打出来（模拟 agent 泄漏），并写文件 */
const LEAK = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{require('fs').writeFileSync('x.txt','1');console.log(JSON.stringify({type:'text',text:'token is '+process.env.MY_TOKEN+' via '+process.env.PLAIN}));console.error('stderr '+process.env.MY_TOKEN);process.exit(0)})`

const adapter: ExecutorAdapter = {
  id: 'codex',
  buildCommand: (input, entry) => ({ bin: entry.bin, args: [...entry.args], stdin: input.prompt, env: { PLAIN: 'ok' } }),
  parseLine: (line): RunEventDraft[] => {
    try {
      const j = JSON.parse(line) as { type?: string; text?: string }
      return [{ type: j.type === 'text' ? 'text' : 'raw', text: j.text ?? line }]
    } catch {
      return [{ type: 'raw', text: line }]
    }
  },
  finalize: async ({ events }) => ({ summary: events.filter((e) => e.type === 'text').at(-1)?.text ?? '', agentSessionId: 'sess-1' }),
}

async function setup(script: string, secrets: Record<string, string> = {}) {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-help-')), { warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })
  const ws = await mkdtemp(join(tmpdir(), 'rt-help-ws-'))
  await runGit(ws, ['init', '-q'])
  await runGit(ws, ['config', 'user.email', 't@example.com'])
  await runGit(ws, ['config', 'user.name', 't'])
  await writeFile(join(ws, 'README.md'), '# x\n')
  await runGit(ws, ['add', '-A'])
  await runGit(ws, ['commit', '-q', '-m', 'init'])
  await data.saveRoom({
    id: 'r1',
    title: '会',
    topic: '',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 24, maxStepsPerPersona: 6, rounds: 1, contextChars: 24_000 },
    status: 'ended',
    workspace: { path: ws, isGit: true },
    createdAt: at,
    updatedAt: at,
  })
  const events: QueueEvent[] = []
  const prompts: string[] = []
  const queue = new TaskQueue({
    data,
    tasks,
    adapters: { codex: adapter },
    resolveEntry: async () => ({ bin: process.execPath, args: ['-e', script] }),
    buildPrompt: ({ task, instruction }) => {
      const p = `任务：${task.title}${instruction ? `\n${instruction}` : ''}`
      prompts.push(p)
      return p
    },
    resolveSecrets: async (names) => Object.fromEntries(names.map((n) => [n, secrets[n]])),
    emit: (e) => events.push(e),
    idleTimeoutMs: 10_000,
  })
  const waitFor = async (id: string, statuses: string[]) => {
    const t0 = Date.now()
    for (;;) {
      const t = await tasks.getTask('r1', id)
      if (
        t &&
        statuses.includes(t.status) &&
        events.some((e) => e.type === 'task:status' && e.task.id === id && e.task.status === t.status)
      )
        return t
      if (Date.now() - t0 > 15_000) throw new Error(`等待超时，当前 ${t?.status}`)
      await new Promise((r) => setTimeout(r, 25))
    }
  }
  return { data, tasks, queue, events, prompts, waitFor, ws }
}

test('求助往返：agent 以标记结尾 → needs_input 带问题；answer 后同一 worktree 续跑并把回答带给 agent', async () => {
  const { queue, waitFor, prompts, events } = await setup(ASK_THEN_DO)
  const [task] = await queue.enqueue('r1', [{ title: '接数据库', description: '', executor: 'codex', policy: 'sandbox' }])
  const asked = await waitFor(task!.id, ['needs_input', 'failed', 'needs_review'])
  assert.equal(asked.status, 'needs_input')
  assert.equal(asked.result?.questions, '1. 用哪个数据库？\n2. 要不要兼容旧接口？')
  assert.equal(asked.result?.error, undefined)
  assert.ok(events.some((e) => e.type === 'task:status' && e.task.status === 'needs_input'))

  await assert.rejects(queue.answer(task!.id, '   '), /不能为空/)
  await assert.rejects(queue.continueTask(task!.id, 'x'), /只有待审阅或失败/)
  const requeued = await queue.answer(task!.id, '用 Postgres\n旧接口保留一个版本')
  assert.equal(requeued.status, 'queued')
  const done = await waitFor(task!.id, ['needs_review', 'failed'])
  assert.equal(done.status, 'needs_review')
  assert.equal(done.result?.summary, '按你的回答做完了')
  assert.equal(done.runs.length, 2)
  assert.match(prompts[1]!, /上次停下来提出了以下问题：\n1\. 用哪个数据库？/)
  assert.match(prompts[1]!, /我的回答：\n用 Postgres/)
  assert.equal((await readFile(join(done.worktreePath!, 'answer.txt'), 'utf8')).trim(), '用 Postgres')
  await assert.rejects(queue.answer(task!.id, '又答一次'), /不在等待回答/)
})

test('密钥注入与脱敏：值进子进程环境，事件流、stderr 日志、总结里都被替换；缺密钥的任务明确失败', async () => {
  const { queue, waitFor, tasks, data } = await setup(LEAK, { MY_TOKEN: 'supersecret-token-123' })
  const [task] = await queue.enqueue('r1', [
    { title: '调接口', description: '', executor: 'codex', policy: 'sandbox', secrets: ['MY_TOKEN'] },
  ])
  const done = await waitFor(task!.id, ['needs_review', 'failed'])
  assert.equal(done.status, 'needs_review')
  assert.equal(done.result?.summary, 'token is *** via ok', '密钥被脱敏，普通 env 原样')
  const events = await tasks.readRunEvents('r1', task!.id, done.runs[0]!)
  assert.ok(events.every((e) => !(e.text ?? '').includes('supersecret')))
  const raw = await readFile(tasks.rawLogFile('r1', task!.id, done.runs[0]!), 'utf8')
  assert.match(raw, /stderr \*\*\*/)
  assert.equal(raw.includes('supersecret'), false)

  const [missing] = await queue.enqueue('r1', [
    { title: '缺密钥', description: '', executor: 'codex', policy: 'sandbox', secrets: ['NOPE_KEY'] },
  ])
  const failed = await waitFor(missing!.id, ['failed', 'needs_review'])
  assert.equal(failed.status, 'failed')
  assert.match(failed.result?.error ?? '', /缺少密钥：NOPE_KEY/)
  assert.equal((await data.getRoom('r1'))?.id, 'r1')
})
