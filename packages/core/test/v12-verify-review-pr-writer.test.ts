import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLlm } from '../src/llm.js'
import { createDiscussionTools } from '../src/engine/discussion-tools.js'
import type { Persona, Room } from '../src/engine/types.js'
import type { ExecutorAdapter } from '../src/executor/adapter.js'
import { buildTaskPrompt } from '../src/executor/brief.js'
import { BUILTIN_WRITER_ID, createBuiltinDeliverableRunner } from '../src/executor/builtin-writer.js'
import { TaskQueue } from '../src/executor/queue.js'
import type { RunEventDraft } from '../src/executor/types.js'
import { buildAiReviewFixInstruction, runWorktreePersonaReview, selectReviewerPersona } from '../src/review/ai-review.js'
import { gitInit, runGit } from '../src/review/git.js'
import { parseGitRemoteRepo, pushAndCreateTaskPr } from '../src/review/pr.js'
import { batchMergeTasks, mergeTask, taskDiff } from '../src/review/review.js'
import { detectWorkspaceVerifyCommands } from '../src/review/verify.js'
import { DataDir } from '../src/store/data-dir.js'
import { TaskStore } from '../src/store/task-store.js'

const at = '2026-12-23T10:00:00.000Z'

function sseTextResponse(text: string): Response {
  const chunks = [
    {
      id: 'cmpl-doc-1',
      object: 'chat.completion.chunk',
      model: 'doc-model',
      choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 90, completion_tokens: 60 },
    },
  ]
  const payload = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
  return new Response(payload, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  })
}

async function waitUntil(fn: () => Promise<boolean>, timeoutMs = 25_000): Promise<void> {
  const t0 = Date.now()
  while (!(await fn())) {
    if (Date.now() - t0 > timeoutMs) throw new Error('等待条件超时')
    await new Promise((r) => setTimeout(r, 25))
  }
}

test('工作区质检命令自动探测（detectWorkspaceVerifyCommands）：识别包管理器与多语言测试命令', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-detect-verify-'))
  await writeFile(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8')
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'demo',
      scripts: {
        typecheck: 'tsc --noEmit',
        test: 'vitest run',
        build: 'vite build',
      },
    }),
    'utf8',
  )
  await writeFile(join(dir, 'Cargo.toml'), '[package]\nname = "demo"\n', 'utf8')

  const cmds = await detectWorkspaceVerifyCommands(dir)
  assert.equal(cmds[0], 'pnpm typecheck && pnpm test')
  assert.ok(cmds.includes('pnpm typecheck'))
  assert.ok(cmds.includes('pnpm test'))
  assert.ok(cmds.includes('cargo test'))
})

test('自动质检与报错自愈循环 + 圆桌岗位 AI Diff 交叉预审：首轮单测挂掉后自动喂回报错修好并产出交叉岗位预审', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-heal-data-')), { now: () => new Date(at), warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })

  const ws = await mkdtemp(join(tmpdir(), 'rt-heal-ws-'))
  await gitInit(ws)
  await runGit(ws, ['config', 'user.email', 'heal@example.com'])
  await runGit(ws, ['config', 'user.name', 'healer'])
  await writeFile(
    join(ws, 'verify-calc.cjs'),
    `const assert = require('node:assert/strict');\nconst { add } = require('./calc.cjs');\nassert.equal(add(2, 3), 5, 'EXPECTED_SUM_5');\nconsole.log('ALL_CALC_TESTS_PASSED');\n`,
    'utf8',
  )
  await runGit(ws, ['add', '-A'])
  await runGit(ws, ['commit', '-q', '-m', 'seed test'])

  const backend: Persona = {
    id: 'be',
    name: '老赵',
    title: '后端工程师',
    department: 'engineering',
    responsibilities: ['服务端编码'],
    concerns: ['性能'],
    style: '',
    authority: 'execute',
    createdAt: at,
    updatedAt: at,
  }
  const qa: Persona = {
    id: 'qa',
    name: '何静',
    title: '测试负责人',
    department: 'quality',
    responsibilities: ['把关回归测试与边界条件'],
    concerns: ['边界漏测'],
    style: '严谨挑剔',
    authority: 'decide',
    createdAt: at,
    updatedAt: at,
  }
  await data.savePersona(backend)
  await data.savePersona(qa)

  const room: Room = {
    id: 'r-heal',
    title: '计算模块研发',
    topic: '实现可靠的加法函数',
    personaIds: ['be', 'qa'],
    deciderPersonaId: 'qa',
    mode: 'round_robin',
    budget: { maxSteps: 6, maxStepsPerPersona: 2, rounds: 1, contextChars: 12_000 },
    status: 'ended',
    workspace: {
      path: ws,
      isGit: true,
      verifyCommand: `"${process.execPath}" verify-calc.cjs`,
      autoVerify: true,
    },
    createdAt: at,
    updatedAt: at,
  }
  await data.saveRoom(room)

  // 验证交叉选人回避执行者本人（be），自动挑出测试负责人（qa）
  const chosenReviewer = selectReviewerPersona(room, { ownerPersonaId: 'be' }, [backend, qa])
  assert.equal(chosenReviewer?.id, 'qa')

  const adapter: ExecutorAdapter = {
    id: 'codex',
    buildCommand: (_input, entry) => ({
      bin: entry.bin,
      args: [
        '-e',
        `
        const fs = require('node:fs');
        let prompt = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (c) => prompt += c);
        process.stdin.on('end', () => {
          if (prompt.includes('EXPECTED_SUM_5')) {
            fs.writeFileSync('calc.cjs', 'exports.add = (a, b) => a + b;\\n', 'utf8');
            console.log(JSON.stringify({ type: 'text', text: '已根据质检报错修复 calc.cjs 加法逻辑', session: 'sess-heal-1' }));
          } else {
            fs.writeFileSync('calc.cjs', 'exports.add = (a, b) => a + b - 1;\\n', 'utf8');
            console.log(JSON.stringify({ type: 'text', text: '初次编写 calc.cjs', session: 'sess-heal-1' }));
          }
        });
      `,
      ],
      stdin: _input.prompt,
    }),
    parseLine: (line): RunEventDraft[] => {
      try {
        const j = JSON.parse(line) as { type?: string; text?: string }
        return [{ type: j.type === 'text' ? 'text' : 'raw', text: j.text ?? line }]
      } catch {
        return [{ type: 'raw', text: line }]
      }
    },
    finalize: async ({ events }) => ({
      summary: events.filter((e) => e.type === 'text').at(-1)?.text ?? 'done',
      agentSessionId: 'sess-heal-1',
    }),
  }

  let capturedReviewPatch = ''
  const queue = new TaskQueue({
    data,
    tasks,
    adapters: { codex: adapter },
    resolveEntry: async () => ({ bin: process.execPath, args: [] }),
    buildPrompt: ({ task, room: rm, instruction }) => buildTaskPrompt({ task, room: rm, instruction }),
    emit: () => {},
    autoVerifyMaxRetries: 1,
    aiReviewTask: async ({ task, room: rm, cwd, verification }) =>
      runWorktreePersonaReview({
        worktreePath: cwd,
        task,
        room: rm,
        personas: [backend, qa],
        decisions: ['必须保证 calc.cjs 通过断言测试'],
        verification,
        now: () => new Date(at),
        llm: {
          async chatJson(schema, _sys, user) {
            capturedReviewPatch = user
            return schema.parse({
              verdict: 'concern',
              summary: '加法主逻辑已修复并通过单测，但建议补充非数字入参校验。',
              highlights: ['add(2, 3) === 5 已通过自动质检'],
              concerns: [{ file: 'calc.cjs', severity: 'low', comment: '可考虑对 NaN 输入增加保护' }],
            })
          },
        },
      }),
  })

  try {
    const [t] = await queue.enqueue('r-heal', [
      {
        title: '实现 calc.cjs',
        description: '导出 add(a, b)',
        ownerPersonaId: 'be',
        executor: 'codex',
        policy: 'sandbox',
      },
    ])

    await waitUntil(async () => (await tasks.getTask('r-heal', t!.id))?.status === 'needs_review')
    const finalTask = (await tasks.getTask('r-heal', t!.id))!

    assert.equal(finalTask.runs.length, 2, '首轮质检失败后应自动开启第 2 轮自愈运行')
    assert.equal(finalTask.result?.verification?.ok, true, '自愈修复后复检应通过')
    assert.equal(finalTask.result?.verification?.attempts, 2, '应记录累计 2 次质检')
    assert.match(finalTask.result?.summary ?? '', /已根据质检报错修复/)

    // 校验 AI 交叉预审结果
    assert.equal(finalTask.result?.aiReview?.reviewerName, '何静')
    assert.equal(finalTask.result?.aiReview?.verdict, 'concern')
    assert.match(capturedReviewPatch, /exports\.add = \(a, b\) => a \+ b;/)
    const fixPrompt = buildAiReviewFixInstruction(finalTask.result!.aiReview!)
    assert.match(fixPrompt, /何静[\s\S]*calc\.cjs[\s\S]*NaN/)
  } finally {
    await queue.shutdown()
  }
})

test('无损快照推送创建 GitHub PR 与 DAG 拓扑一键批量合并：推 PR 不破坏本地 staged diff，批量按依赖顺序合并', async () => {
  assert.deepEqual(parseGitRemoteRepo('git@github.com:FUDAHA99/roundtable.git'), {
    provider: 'github',
    host: 'github.com',
    owner: 'FUDAHA99',
    repo: 'roundtable',
    webBaseUrl: 'https://github.com/FUDAHA99/roundtable',
    apiBaseUrl: 'https://api.github.com',
  })

  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-pr-data-')), { now: () => new Date(at), warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })

  // 创建本地 bare 仓库充当 origin，再在工作区关联 origin（在配置 url 前推送到真实本地裸仓，测试 API 时切 github URL 或多 remote）
  const bareOrigin = await mkdtemp(join(tmpdir(), 'rt-bare-origin-'))
  await runGit(bareOrigin, ['init', '--bare'])

  const ws = await mkdtemp(join(tmpdir(), 'rt-pr-ws-'))
  await gitInit(ws)
  await runGit(ws, ['config', 'user.email', 'pr@example.com'])
  await runGit(ws, ['config', 'user.name', 'pr-tester'])
  await writeFile(join(ws, 'base.txt'), 'init\n', 'utf8')
  await runGit(ws, ['add', '-A'])
  await runGit(ws, ['commit', '-q', '-m', 'base'])
  await runGit(ws, ['remote', 'add', 'origin', bareOrigin])
  // 利用 git url.<base>.pushInsteadOf 让 origin 的 get-url 显示为 GitHub 地址，而实际 git push 推向本地 bareOrigin！
  await runGit(ws, ['remote', 'set-url', 'origin', 'https://github.com/acme/roundtable-demo.git'])
  await runGit(ws, ['config', `url.${bareOrigin}.pushInsteadOf`, 'https://github.com/acme/roundtable-demo.git'])

  const room: Room = {
    id: 'r-pr',
    title: '批量交付与 PR 房',
    topic: '',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 6, maxStepsPerPersona: 2, rounds: 1, contextChars: 12_000 },
    status: 'ended',
    workspace: { path: ws, isGit: true },
    createdAt: at,
    updatedAt: at,
  }
  await data.saveRoom(room)

  const adapter: ExecutorAdapter = {
    id: 'codex',
    buildCommand: (input, entry) => {
      const title = input.task.title
      const script =
        title === 'dag-1'
          ? `require('fs').writeFileSync('step1.ts', 'export const a = 1;\\n');`
          : title === 'dag-2'
            ? `const fs = require('fs'); if (!fs.existsSync('step1.ts')) process.exit(2); fs.writeFileSync('step2.ts', 'export const b = 2;\\n');`
            : `process.exit(1);`
      return { bin: entry.bin, args: ['-e', script] }
    },
    parseLine: (line) => [{ type: 'raw', text: line }],
    finalize: async () => ({ summary: '已完成模块代码' }),
  }

  const queue = new TaskQueue({
    data,
    tasks,
    adapters: { codex: adapter },
    resolveEntry: async () => ({ bin: process.execPath, args: [] }),
    buildPrompt: ({ task }) => task.title,
    emit: () => {},
    maxParallel: 2,
  })

  try {
    const [t1, t2, tFail, tBlocked] = await queue.enqueue('r-pr', [
      { title: 'dag-1', description: '基础层', executor: 'codex', policy: 'sandbox', sourceItemId: 'a1' },
      { title: 'dag-2', description: '上层调用', executor: 'codex', policy: 'sandbox', sourceItemId: 'a2', dependsOn: ['a1'] },
      { title: 'dag-fail', description: '故意失败', executor: 'codex', policy: 'sandbox', sourceItemId: 'a3' },
      { title: 'dag-blocked', description: '依赖失败项', executor: 'codex', policy: 'sandbox', sourceItemId: 'a4', dependsOn: ['a3'] },
    ])

    await waitUntil(async () => {
      const s1 = (await tasks.getTask('r-pr', t1!.id))?.status
      const s2 = (await tasks.getTask('r-pr', t2!.id))?.status
      const s3 = (await tasks.getTask('r-pr', tFail!.id))?.status
      return s1 === 'needs_review' && s2 === 'needs_review' && s3 === 'failed'
    })

    // 1. 先对 t1 执行无损快照推送并创建 GitHub PR
    const readyT1 = (await tasks.getTask('r-pr', t1!.id))!
    let createdPrPayload: Record<string, unknown> | undefined
    const prRes = await pushAndCreateTaskPr(readyT1, room, {
      tasks,
      decisions: ['对外提供导出变量 a'],
      githubToken: 'ghp_mock_token_123',
      allowGhCli: false,
      fetchImpl: async (url, init) => {
        const u = String(url)
        if (u.includes('/pulls?')) {
          return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
        }
        createdPrPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return new Response(JSON.stringify({ number: 88, html_url: 'https://github.com/acme/roundtable-demo/pull/88' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      },
    })

    assert.equal(prRes.pushed, true)
    assert.equal(prRes.createdVia, 'github_api')
    assert.equal(prRes.prNumber, 88)
    assert.equal(prRes.task.prUrl, 'https://github.com/acme/roundtable-demo/pull/88')
    assert.match(String(createdPrPayload?.body ?? ''), /对外提供导出变量 a/)

    // 验证 bareOrigin 远端确实收到了推送的分支提交
    const remoteBranches = await runGit(bareOrigin, ['branch', '--list'])
    assert.ok(remoteBranches.includes(readyT1.branch!), '远端裸仓库应收到任务专属分支')

    // 验证推送 PR 后本地 worktree 的 taskDiff 依然 100% 完好！
    const diffAfterPr = await taskDiff(prRes.task, { tasks })
    assert.deepEqual(
      diffAfterPr.files.map((f) => f.path),
      ['step1.ts'],
    )

    // 2. 故意把列表倒序传入 batchMergeTasks，验证它自动按拓扑序 t1 -> t2 一键合并，并跳过前置失败的项
    // 把 tBlocked 人工设为 needs_review 以验证 batchMergeTasks 对未合并前置的拦截保护
    await tasks.updateTask('r-pr', tBlocked!.id, (cur) => ({ ...cur, status: 'needs_review', inPlace: true }))
    const allNow = await tasks.listTasks('r-pr')
    const reversed = [...allNow].reverse()

    const batchOut = await batchMergeTasks(room, reversed, { tasks })
    assert.deepEqual(
      batchOut.merged.map((m) => m.task.title),
      ['dag-1', 'dag-2'],
    )
    assert.equal(batchOut.stoppedOnError, undefined)
    assert.equal(batchOut.skippedBlocked.length, 1)
    assert.equal(batchOut.skippedBlocked[0]?.title, 'dag-blocked')

    // 主分支同时拥有 step1.ts 与 step2.ts
    assert.match(await readFile(join(ws, 'step1.ts'), 'utf8'), /a = 1/)
    assert.match(await readFile(join(ws, 'step2.ts'), 'utf8'), /b = 2/)
  } finally {
    await queue.shutdown()
  }
})

test('内置非研发岗位「文档/调研执行器」（builtin）：无代码工作区直出 PRD、多轮续跑修订与采纳归档', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-writer-data-')), { now: () => new Date(at), warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })

  const pm: Persona = {
    id: 'pm',
    name: '苏雨',
    title: '产品经理',
    department: 'product',
    responsibilities: ['撰写 PRD 与定价方案'],
    concerns: ['用户转化漏斗'],
    style: '清晰务实',
    authority: 'advise',
    defaultExecutor: BUILTIN_WRITER_ID,
    createdAt: at,
    updatedAt: at,
  }
  await data.savePersona(pm)

  // 注意：这个房间完全没有绑定任何 workspace！
  const room: Room = {
    id: 'r-doc',
    title: '年付增长策略会',
    topic: '制定独立开发者年付推广方案',
    personaIds: ['pm'],
    mode: 'round_robin',
    budget: { maxSteps: 6, maxStepsPerPersona: 2, rounds: 1, contextChars: 12_000 },
    status: 'ended',
    createdAt: at,
    updatedAt: at,
  }
  await data.saveRoom(room)

  let callCount = 0
  let secondRoundUserMsg = ''
  const llm = createLlm(
    { baseUrl: 'http://127.0.0.1:9/v1', model: 'doc-model', apiKey: 'sk-test' },
    {
      fetchImpl: async (_input, init) => {
        callCount += 1
        const body = JSON.parse(String(init?.body ?? '{}')) as { messages: Array<{ role: string; content: string }> }
        if (callCount === 1) {
          return sseTextResponse('# 年付推广 PRD v1\n\n- 年付 8 折主推\n- 首月目标转化率 18%')
        }
        secondRoundUserMsg = body.messages.find((m) => m.role === 'user')?.content ?? ''
        return sseTextResponse('# 年付推广 PRD v2（含退款保障）\n\n- 年付 8 折主推\n- 新增 14 天无理由按比例退款条款')
      },
    },
  )

  const queue = new TaskQueue({
    data,
    tasks,
    adapters: {},
    resolveEntry: async () => {
      throw new Error('不应调用外部 CLI')
    },
    buildPrompt: ({ task, room: rm, instruction }) => buildTaskPrompt({ task, room: rm, instruction }),
    emit: () => {},
    builtinRunner: createBuiltinDeliverableRunner({
      llm,
      getPersonas: () => data.listPersonas(),
      roomStorageDir: (rid) => join(data.root, 'rooms', rid),
      toolsFor: () =>
        createDiscussionTools({
          searchKnowledge: async (q) => `知识库命中：${q}`,
        }),
      now: () => new Date(at),
    }),
  })

  try {
    const [docTask] = await queue.enqueue('r-doc', [
      {
        title: '输出年付推广 PRD',
        description: '明确折扣与转化目标',
        ownerPersonaId: 'pm',
        executor: BUILTIN_WRITER_ID,
        policy: 'sandbox',
      },
    ])

    await waitUntil(async () => (await tasks.getTask('r-doc', docTask!.id))?.status === 'needs_review')
    const v1Task = (await tasks.getTask('r-doc', docTask!.id))!
    assert.match(v1Task.result?.deliverable?.content ?? '', /年付推广 PRD v1/)
    assert.match(v1Task.result?.summary ?? '', /苏雨（产品经理）已完成交付文档/)

    // 带修订意见续跑迭代第 2 版
    await queue.continueTask(v1Task.id, '请补充 14 天无理由按比例退款保障条款')
    await waitUntil(async () => {
      const cur = await tasks.getTask('r-doc', v1Task.id)
      return cur?.status === 'needs_review' && cur.runs.length === 2
    })

    const v2Task = (await tasks.getTask('r-doc', v1Task.id))!
    assert.match(secondRoundUserMsg, /上一版交付文档全文[\s\S]*年付推广 PRD v1/, '修订轮应自动携带上一版交付物全文')
    assert.match(v2Task.result?.deliverable?.content ?? '', /14 天无理由按比例退款条款/)
    assert.equal(await readFile(v2Task.result!.deliverable!.path, 'utf8'), `${v2Task.result!.deliverable!.content}\n`)

    // 无工作区房间同样支持审阅通过（采纳归档为 merged）
    const adopted = await mergeTask(v2Task, room, { tasks })
    assert.equal(adopted.task.status, 'merged')
  } finally {
    await queue.shutdown()
  }
})
