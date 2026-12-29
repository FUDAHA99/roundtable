import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakeAdapterFactory } from '../src/bridge/adapters/fake.js'
import { parseControlBindCommand, parseControlCommand, RemoteController } from '../src/bridge/remote-control.js'
import { BridgeService } from '../src/bridge/service.js'
import { BridgeStore } from '../src/bridge/store.js'
import { buildConvergencePrompt, buildModeratorPrompt, buildPersonaSystemPrompt, renderHistory } from '../src/engine/prompt.js'
import { RoomEngine } from '../src/engine/room-engine.js'
import type { ExecutorAdapter } from '../src/executor/adapter.js'
import { TaskQueue } from '../src/executor/queue.js'
import type { RunEventDraft } from '../src/executor/types.js'
import type { LlmClient } from '../src/llm.js'
import { createRegistries } from '../src/registry/index.js'
import { gitInit, runGit } from '../src/review/git.js'
import { EXTRACT_FILE, writeAtomic } from '../src/store.js'
import { DataDir } from '../src/store/data-dir.js'
import { TaskStore } from '../src/store/task-store.js'
import { WorkflowRunner } from '../src/workflow/runner.js'
import { WorkflowStore } from '../src/workflow/store.js'

const at = '2026-12-14T11:00:00.000Z'

async function waitUntil(fn: () => Promise<boolean> | boolean, timeoutMs = 15_000): Promise<void> {
  const t0 = Date.now()
  while (!(await fn())) {
    if (Date.now() - t0 > timeoutMs) throw new Error('等待条件超时')
    await new Promise((r) => setTimeout(r, 25))
  }
}

test('控场指令解析：绑定控场码与 6 类控场指令（含全角符号），普通发言不误判', () => {
  assert.equal(parseControlBindCommand('绑定控场 １２３４５６'), '123456')
  assert.equal(parseControlBindCommand('@圆桌助手绑定控场654321', { gluedMention: true }), '654321')
  assert.equal(parseControlBindCommand('绑定 123456'), undefined)

  assert.deepEqual(parseControlCommand('状态'), { kind: 'status' })
  assert.deepEqual(parseControlCommand('/待办'), { kind: 'status' })
  assert.deepEqual(parseControlCommand('回答 ＃t3 用 Postgres 16'), { kind: 'answer', target: 'T3', answer: '用 Postgres 16' })
  assert.deepEqual(parseControlCommand('派发 全部'), { kind: 'dispatch', selection: 'all' })
  assert.deepEqual(parseControlCommand('派发 1，3'), { kind: 'dispatch', selection: [1, 3] })
  assert.deepEqual(parseControlCommand('合并 #T5'), { kind: 'merge', target: 'T5' })
  assert.deepEqual(parseControlCommand('丢弃 T5'), { kind: 'discard', target: 'T5' })
  assert.deepEqual(parseControlCommand('继续 #w2'), { kind: 'continue_workflow', target: 'W2' })
  assert.equal(parseControlCommand('大家觉得把两个方案合并怎么样？'), undefined)
})

test('远程控场全链路：私聊绑定防群泄密、非本人指令被忽略、回答提问、派发行动项、合并前冲突与全权限拦截及审计消息', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rt-rc-'))
  const data = new DataDir(root, { warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })
  const ws = await mkdtemp(join(tmpdir(), 'rt-rc-ws-'))
  await gitInit(ws)
  await runGit(ws, ['config', 'user.email', 't@example.com'])
  await runGit(ws, ['config', 'user.name', 'tester'])
  await writeFile(join(ws, 'app.txt'), 'base\n', 'utf8')
  await runGit(ws, ['add', '-A'])
  await runGit(ws, ['commit', '-q', '-m', 'base'])

  await data.saveRoom({
    id: 'r1',
    title: '架构评审室',
    topic: '数据库选型',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 6, maxStepsPerPersona: 2, rounds: 1, contextChars: 12_000 },
    status: 'ended',
    workspace: { path: ws, isGit: true },
    createdAt: at,
    updatedAt: at,
  })

  // 写入一份会议提取产物供「派发 1」测试
  const sessDir = data.sessionDir('r1', 'sess-1')
  await mkdir(sessDir, { recursive: true })
  await writeAtomic(
    join(sessDir, EXTRACT_FILE),
    JSON.stringify({
      roomId: 'r1',
      turnId: 'turn-1',
      sessionId: 'sess-1',
      summary: '确定接入数据库',
      decisions: ['采用关系型库'],
      disagreements: [],
      open_questions: [],
      action_items: [
        { id: 'ai-1', title: '求助任务', description: '先问用什么库', rationale: '落地', owner_role: '后端', priority: 'high' },
        { id: 'ai-2', title: '冲突任务', description: '改 app.txt', rationale: '落地', owner_role: '后端', priority: 'medium' },
      ],
      model: 'fake',
      extracted_at: at,
    }),
  )

  const adapter: ExecutorAdapter = {
    id: 'codex',
    buildCommand: (input, entry) => {
      const title = input.task.title
      const script =
        title === '求助任务'
          ? `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
            if (s.includes('我的回答')) {
              require('fs').writeFileSync('db.txt', 'postgres\\n');
              console.log(JSON.stringify({type:'text',text:'已按回答接入 Postgres'}));
              process.exit(0);
            }
            console.log(JSON.stringify({type:'text',text:'【需要你回答】\\n用哪个数据库？'}));
          })`
          : `require('fs').writeFileSync('app.txt', 'from-agent\\n');console.log(JSON.stringify({type:'text',text:'done'}));`
      return { bin: entry.bin, args: ['-e', script], stdin: input.prompt }
    },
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

  const fakeLlm: LlmClient = {
    ping: async () => {},
    chatText: async () => 'ok',
    chatJson: async () => {
      throw new Error('unused')
    },
    chatStream: async () => ({ text: 'ok', model: 'fake' }),
  }
  const engine = new RoomEngine({
    data,
    llm: fakeLlm,
    prompts: {
      persona: buildPersonaSystemPrompt,
      convergence: buildConvergencePrompt,
      history: renderHistory,
      moderator: buildModeratorPrompt,
    },
  })

  const refs: { controller?: RemoteController; bridge?: BridgeService } = {}
  const queue = new TaskQueue({
    data,
    tasks,
    adapters: { codex: adapter },
    resolveEntry: async () => ({ bin: process.execPath, args: [] }),
    buildPrompt: ({ task, instruction }) => `${task.title}\n${instruction ?? ''}`,
    emit: (e) => {
      if (
        e.type === 'task:status' &&
        refs.controller &&
        refs.bridge &&
        (e.task.status === 'needs_input' || e.task.status === 'needs_review')
      ) {
        void refs.controller.buildTaskPushNotice(e.task).then((n) => (n ? refs.bridge!.pushControlNotice(n) : 0))
      }
    },
  })

  const workflows = new WorkflowStore(root, 'c1', { warn: () => {} })
  const workflowRunner = new WorkflowRunner({
    company: { id: 'c1', name: '测试公司' },
    data,
    tasks,
    queue,
    engine,
    store: workflows,
    notifiers: createRegistries().notifiers,
    notify: async () => ({ ok: true }),
  })

  const controller = new RemoteController({
    data,
    tasks,
    queue,
    workflows,
    workflowRunner,
    defaultExecutor: () => 'codex',
  })
  refs.controller = controller

  const fakeFactory = fakeAdapterFactory()
  const bridge = new BridgeService({
    store: new BridgeStore(join(root, 'bridge'), { warn: () => {} }),
    engine,
    getRoom: (id) => data.getRoom(id),
    readTurnMessages: (roomId, turnId) => data.readTurnMessages(roomId, turnId),
    adapters: { fake: fakeFactory },
    resolveSecret: async () => undefined,
    executeControl: (cmd, ctx) => controller.execute(cmd, ctx),
    emit: () => {},
  })
  refs.bridge = bridge

  await bridge.start()
  try {
    const conn = await bridge.createConnection({ platform: 'fake', name: '测试机器人', enabled: true })
    await waitUntil(() => bridge.health(conn.id).state === 'connected')
    const fakeAdapter = fakeFactory.instances.get(conn.id)!

    // 1. 绑定外部客户业务群 group-1，设置 owner-1 为本人
    const roomBind = await bridge.createBindCode('r1', conn.id)
    await bridge.injectFake(conn.id, { chatId: 'group-1', chatType: 'group', text: `绑定 ${roomBind.code}` })
    await waitUntil(() => Boolean(bridge.bindingForRoom('r1')))
    await bridge.updateBinding('r1', { ownerUserIds: ['owner-1'] })

    // 2. 生成控场绑定码：误发在群聊里应被拒绝，在私聊 p2p-owner 发才成功绑定
    const ctrlBind = bridge.createControlBindCode(conn.id)
    await bridge.injectFake(conn.id, {
      chatId: 'group-1',
      chatType: 'group',
      sender: { id: 'owner-1', isBot: false },
      text: `绑定控场 ${ctrlBind.code}`,
    })
    await waitUntil(() => fakeAdapter.sent.some((m) => m.chatId === 'group-1' && m.text.includes('私聊')))
    assert.equal(bridge.listConnections()[0]?.controlChat, undefined, '群聊里不得绑定控场通道')

    await bridge.injectFake(conn.id, {
      chatId: 'p2p-owner',
      chatType: 'p2p',
      sender: { id: 'owner-1', isBot: false },
      text: `绑定控场 ${ctrlBind.code}`,
    })
    await waitUntil(() => Boolean(bridge.listConnections()[0]?.controlChat))
    assert.equal(bridge.listConnections()[0]?.remoteControl, true)

    // 3. 主人在私聊下达「派发 1」→ 派发「求助任务」→ 任务跑进 needs_input，且待办只推到 p2p-owner 不推到客户群 group-1！
    await bridge.injectFake(conn.id, { chatId: 'p2p-owner', chatType: 'p2p', sender: { id: 'owner-1', isBot: false }, text: '派发 1' })
    await waitUntil(async () => (await tasks.listTasks('r1')).some((t) => t.status === 'needs_input'))
    await waitUntil(() => fakeAdapter.sent.some((m) => m.chatId === 'p2p-owner' && m.text.includes('工位待你回答 · #T1')))
    assert.equal(
      fakeAdapter.sent.some((m) => m.chatId === 'group-1' && m.text.includes('工位待你回答')),
      false,
      '内部工位提问绝不泄露到外部业务群',
    )

    // 4. 外部客户在 group-1 伪造发送「回答 #T1 用 MySQL」→ 必须被当作普通客人发言，任务仍停在 needs_input！
    await bridge.injectFake(conn.id, {
      chatId: 'group-1',
      chatType: 'group',
      sender: { id: 'customer-evil', name: '外部客户', isBot: false },
      text: '回答 #T1 用 MySQL',
    })
    await waitUntil(async () => (await data.readMessages('r1')).some((m) => m.senderType === 'guest' && m.content.includes('回答 #T1')))
    assert.equal((await tasks.listTasks('r1'))[0]?.status, 'needs_input', '非本人发出的指令绝不生效')

    // 5. 本人在私聊发送「回答 #T1 用 Postgres」→ 任务续跑完成进入 needs_review，再发「合并 #T1」成功合入主分支！
    await bridge.injectFake(conn.id, {
      chatId: 'p2p-owner',
      chatType: 'p2p',
      sender: { id: 'owner-1', isBot: false },
      text: '回答 #T1 用 Postgres',
    })
    await waitUntil(async () => (await tasks.listTasks('r1'))[0]?.status === 'needs_review')

    await bridge.injectFake(conn.id, { chatId: 'p2p-owner', chatType: 'p2p', sender: { id: 'owner-1', isBot: false }, text: '合并 #T1' })
    await waitUntil(async () => (await tasks.listTasks('r1'))[0]?.status === 'merged')
    assert.equal((await readFile(join(ws, 'db.txt'), 'utf8')).trim(), 'postgres')

    // 6. 安全护栏验证：全权限档任务拒绝远程合并；冲突任务被预检拦截并允许远程丢弃
    const [fullTask, conflictTask] = await queue.enqueue('r1', [
      { title: '全权限任务', description: '', executor: 'codex', policy: 'full' },
      { title: '冲突任务', description: '', executor: 'codex', policy: 'sandbox' },
    ])
    await waitUntil(async () => {
      const a = await tasks.getTask('r1', fullTask!.id)
      const b = await tasks.getTask('r1', conflictTask!.id)
      return a?.status === 'needs_review' && b?.status === 'needs_review'
    })

    const fullCode = controller.taskCode(fullTask!.id)
    const fullReply = await controller.execute({ kind: 'merge', target: fullCode })
    assert.match(fullReply, /拒绝远程合并.*全权限档/)
    assert.equal((await tasks.getTask('r1', fullTask!.id))?.status, 'needs_review')

    // 在主分支改 app.txt 制造合并冲突
    await writeFile(join(ws, 'app.txt'), 'main-diverged\n', 'utf8')
    await runGit(ws, ['add', '-A'])
    await runGit(ws, ['commit', '-q', '-m', 'diverge'])

    const conflictCode = controller.taskCode(conflictTask!.id)
    const conflictReply = await controller.execute({ kind: 'merge', target: conflictCode })
    assert.match(conflictReply, /已拦截合并.*app\.txt/)
    assert.equal(await runGit(ws, ['status', '--porcelain']), '', '冲突拦截后主工作区保持干净')

    const discardReply = await controller.execute({ kind: 'discard', target: conflictCode })
    assert.match(discardReply, /已丢弃/)
    assert.equal((await tasks.getTask('r1', conflictTask!.id))?.status, 'discarded')

    // 验证所有远程操作都写入了房间系统消息供追溯
    const sysMsgs = (await data.readMessages('r1')).filter((m) => m.senderType === 'system')
    assert.ok(sysMsgs.some((m) => m.content.includes('派发了')))
    assert.ok(sysMsgs.some((m) => m.content.includes('回答了工位')))
    assert.ok(sysMsgs.some((m) => m.content.includes('批准合并任务')))
    assert.ok(sysMsgs.some((m) => m.content.includes('丢弃了任务')))
  } finally {
    await bridge.stop()
    await queue.shutdown()
  }
})
