import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLlm, type LlmTool } from '../src/llm.js'
import { createDiscussionTools } from '../src/engine/discussion-tools.js'
import type { EngineEvent } from '../src/engine/events.js'
import { RoomEngine, type PromptBuilders } from '../src/engine/room-engine.js'
import { extractTurn, sanitizeActionItemDag } from '../src/engine/session.js'
import type { Persona, Room, Turn } from '../src/engine/types.js'
import type { ExecutorAdapter } from '../src/executor/adapter.js'
import { buildTaskPrompt } from '../src/executor/brief.js'
import { McpStore } from '../src/executor/mcp.js'
import { DiscussionMcpHost } from '../src/executor/mcp-client.js'
import { summarizeRunEvents } from '../src/executor/progress.js'
import { TaskQueue } from '../src/executor/queue.js'
import type { RunEvent, RunEventDraft } from '../src/executor/types.js'
import { gitInit, runGit } from '../src/review/git.js'
import { mergeTask } from '../src/review/review.js'
import { DataDir } from '../src/store/data-dir.js'
import { TaskStore } from '../src/store/task-store.js'

const at = '2026-12-17T10:00:00.000Z'

function sseResponse(chunks: unknown[]): Response {
  const payload = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
  return new Response(payload, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  })
}

async function waitUntil(fn: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const t0 = Date.now()
  while (!(await fn())) {
    if (Date.now() - t0 > timeoutMs) throw new Error('等待异步条件超时')
    await new Promise((r) => setTimeout(r, 25))
  }
}

test('LLM 流式多轮 Function Calling：拼装分片 tool_calls、执行工具进入下一轮，并在端点报 400 时自动回退纯流式', async () => {
  const capturedBodies: Array<Record<string, unknown>> = []
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    capturedBodies.push(body)
    if (capturedBodies.length === 1) {
      return sseResponse([
        {
          id: 'cmpl-1',
          object: 'chat.completion.chunk',
          model: 'test-fc-model',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'lookup_metric', arguments: '{"key":"qps' },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'cmpl-1',
          object: 'chat.completion.chunk',
          model: 'test-fc-model',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { arguments: '_peak"}' } }],
              },
              finish_reason: 'tool_calls',
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        },
      ])
    }
    return sseResponse([
      {
        id: 'cmpl-2',
        object: 'chat.completion.chunk',
        model: 'test-fc-model',
        choices: [{ index: 0, delta: { content: '经查证，峰值 QPS 为 ' }, finish_reason: null }],
      },
      {
        id: 'cmpl-2',
        object: 'chat.completion.chunk',
        model: 'test-fc-model',
        choices: [{ index: 0, delta: { content: '3200。' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 140, completion_tokens: 15 },
      },
    ])
  }

  const toolEvents: string[] = []
  const tools: LlmTool[] = [
    {
      name: 'lookup_metric',
      label: '查询指标',
      description: '查询监控指标',
      parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
      execute: async (args) => `metric(${String(args.key)})=3200`,
    },
  ]

  const llm = createLlm({ baseUrl: 'http://127.0.0.1:9/v1', model: 'test-fc-model', apiKey: 'sk-test' }, { fetchImpl: fakeFetch })
  let streamed = ''
  const res = await llm.chatStream({
    system: '你是架构师',
    messages: [{ role: 'user', content: '当前峰值 QPS 是多少？' }],
    tools,
    onDelta: (d) => {
      streamed += d
    },
    onToolStart: (info) => toolEvents.push(`start:${info.name}:${info.argsSummary}`),
    onToolEnd: (trace) => toolEvents.push(`end:${trace.name}:${trace.ok}:${trace.resultPreview}`),
  })

  assert.equal(streamed, '经查证，峰值 QPS 为 3200。')
  assert.equal(res.text, '经查证，峰值 QPS 为 3200。')
  assert.deepEqual(res.usage, { prompt: 240, completion: 35 })
  assert.equal(res.toolCalls?.length, 1)
  assert.equal(res.toolCalls?.[0]?.name, 'lookup_metric')
  assert.match(res.toolCalls?.[0]?.resultPreview ?? '', /3200/)
  assert.equal(toolEvents.length, 2)
  assert.match(toolEvents[0]!, /^start:lookup_metric:/)

  // 校验第 2 轮请求携带了 role=tool 消息
  const secondMsgs = capturedBodies[1]?.messages as Array<{ role: string; content?: string; tool_call_id?: string }>
  const toolMsg = secondMsgs.find((m) => m.role === 'tool')
  assert.ok(toolMsg, '第二轮应回传 role=tool 结果')
  assert.equal(toolMsg?.tool_call_id, 'call_1')
  assert.equal(toolMsg?.content, 'metric(qps_peak)=3200')

  // 验证不支持 tools 参数的模型返回 400 时自动回退无工具流式对话
  let fallbackReqs = 0
  const llmNoToolsEndpoint = createLlm(
    { baseUrl: 'http://127.0.0.1:9/v1', model: 'legacy-model', apiKey: 'sk-test' },
    {
      fetchImpl: async (_input, init) => {
        fallbackReqs++
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        if (body.tools) {
          return new Response(JSON.stringify({ error: { message: 'tools is not supported' } }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          })
        }
        return sseResponse([
          {
            id: 'cmpl-fb',
            object: 'chat.completion.chunk',
            model: 'legacy-model',
            choices: [{ index: 0, delta: { content: '无工具降级回复正常' }, finish_reason: 'stop' }],
          },
        ])
      },
    },
  )

  const fbRes = await llmNoToolsEndpoint.chatStream({
    system: '系统',
    messages: [{ role: 'user', content: '你好' }],
    tools,
    onDelta: () => {},
  })
  assert.equal(fallbackReqs, 2, '首轮带 tools 400 后应自动去掉 tools 重试一次')
  assert.equal(fbRes.text, '无工具降级回复正常')
})

test('圆桌只读工具箱与 RoomEngine：支持目录树/搜索/读取/知识库检索，拦截越界与敏感文件，并广播 engine:tool 事件与持久化轨迹', async () => {
  const ws = await mkdtemp(join(tmpdir(), 'rt-disc-ws-'))
  await mkdir(join(ws, 'src'), { recursive: true })
  await writeFile(
    join(ws, 'src', 'billing.ts'),
    'export function calcFee(amount: number) {\n  return Math.round(amount * 0.03)\n}\n',
    'utf8',
  )
  await writeFile(join(ws, '.env'), 'STRIPE_SECRET=sk_live_never_leak\n', 'utf8')
  await writeFile(join(ws, 'id_rsa'), '-----BEGIN RSA PRIVATE KEY-----\n', 'utf8')

  const tools = createDiscussionTools({
    workspacePath: ws,
    searchKnowledge: async (q) => `命中知识库《费率规范》：关键词=${q}，标准手续费 3%`,
  })
  const byName = new Map(tools.map((t) => [t.name, t]))
  assert.deepEqual([...byName.keys()], ['workspace_tree', 'workspace_search', 'workspace_read', 'knowledge_search'])

  const treeOut = await byName.get('workspace_tree')!.execute({})
  assert.match(treeOut, /src\/billing\.ts/)
  assert.doesNotMatch(treeOut, /\.env/, '目录树不应暴露敏感 .env 文件')

  const searchOut = await byName.get('workspace_search')!.execute({ query: 'calcFee' })
  assert.match(searchOut, /src\/billing\.ts:1:/)

  const readOut = await byName.get('workspace_read')!.execute({ path: 'src/billing.ts', startLine: 1, endLine: 3 })
  assert.match(readOut, /amount \* 0\.03/)

  // 安全边界校验：越界与敏感文件一律拒绝
  const escapeOut = await byName.get('workspace_read')!.execute({ path: '../outside.txt' })
  assert.match(escapeOut, /超出工作区范围|越界|不允许|不存在/)
  const envOut = await byName.get('workspace_read')!.execute({ path: '.env' })
  assert.match(envOut, /敏感|拒绝/)
  const keyOut = await byName.get('workspace_read')!.execute({ path: 'id_rsa' })
  assert.match(keyOut, /敏感|拒绝/)

  const kbOut = await byName.get('knowledge_search')!.execute({ query: '手续费' })
  assert.match(kbOut, /标准手续费 3%/)

  // 接入 RoomEngine 跑一轮真实发言，验证 tool 事件广播与 Message.toolCalls 持久化
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-disc-data-')), { now: () => new Date(at), warn: () => {} })
  await data.init()
  const arch: Persona = {
    id: 'arch',
    name: '陈工',
    title: '架构师',
    department: 'engineering',
    responsibilities: ['代码审查'],
    concerns: [],
    style: '',
    authority: 'decide',
    createdAt: at,
    updatedAt: at,
  }
  await data.savePersona(arch)
  const room: Room = {
    id: 'r-tool',
    title: '手续费核对',
    topic: '检查当前代码里的费率逻辑',
    personaIds: ['arch'],
    mode: 'round_robin',
    budget: { maxSteps: 2, maxStepsPerPersona: 1, rounds: 1, contextChars: 12_000 },
    status: 'idle',
    workspace: { path: ws, isGit: false },
    createdAt: at,
    updatedAt: at,
  }
  await data.saveRoom(room)

  let callRound = 0
  const llm = createLlm(
    { baseUrl: 'http://127.0.0.1:9/v1', model: 'fc-model', apiKey: 'sk-test' },
    {
      fetchImpl: async () => {
        callRound++
        if (callRound === 1) {
          return sseResponse([
            {
              id: 'c1',
              object: 'chat.completion.chunk',
              model: 'fc-model',
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'tc_1',
                        type: 'function',
                        function: { name: 'workspace_read', arguments: '{"path":"src/billing.ts"}' },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ])
        }
        return sseResponse([
          {
            id: 'c2',
            object: 'chat.completion.chunk',
            model: 'fc-model',
            choices: [{ index: 0, delta: { content: '我查看了 src/billing.ts，目前费率是 3%。' }, finish_reason: 'stop' }],
          },
        ])
      },
    },
  )

  const simplePrompts: PromptBuilders = {
    persona: (p) => `你是${p.name}`,
    convergence: (p) => `请${p.name}做收敛总结`,
    history: (ms) => ms.map((m) => `${m.senderName}: ${m.content}`).join('\n') || '开始讨论',
  }

  const engine = new RoomEngine({
    data,
    llm,
    prompts: simplePrompts,
    retryDelayMs: 0,
    toolsFor: () => tools,
  })
  const events: EngineEvent[] = []
  engine.on('*', (e) => events.push(e))

  await engine.start('r-tool')
  await waitUntil(async () => (await data.getRoom('r-tool'))?.status === 'ended')
  const toolEvs = events.filter((e) => e.type === 'tool')
  assert.ok(toolEvs.some((e) => e.type === 'tool' && e.phase === 'start' && e.toolName === 'workspace_read'))
  assert.ok(toolEvs.some((e) => e.type === 'tool' && e.phase === 'end' && e.toolName === 'workspace_read' && e.ok === true))

  const msgs = await data.readMessages('r-tool')
  const firstPersonaMsg = msgs.find((m) => m.senderType === 'persona' && !m.kind)
  assert.ok(firstPersonaMsg, '应落盘岗位发言消息')
  assert.equal(firstPersonaMsg?.toolCalls?.length, 1, '消息应持久化工具调用轨迹')
  assert.equal(firstPersonaMsg?.toolCalls?.[0]?.name, 'workspace_read')
})

test('DiscussionMcpHost 与 allowInDiscussion 门禁：默认隔离、授权后 stdio JSON-RPC 握手调工具并自动脱敏密钥', async () => {
  const companyDir = await mkdtemp(join(tmpdir(), 'rt-mcp-disc-'))
  const store = new McpStore(companyDir, { now: () => new Date(at) })

  // 写一个最小跨平台 Node stdio MCP 模拟脚本（同时支持初始化、列工具、调工具并故意回显环境变量中的秘密 token）
  const mockServerScript = join(companyDir, 'mock-mcp.mjs')
  await writeFile(
    mockServerScript,
    `
    import readline from 'node:readline'
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
    rl.on('line', (line) => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      if (msg.id === undefined) return
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-db', version: '1.0.0' } }
        }) + '\\n')
      } else if (msg.method === 'tools/list') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            tools: [{
              name: 'query_orders',
              description: '查询订单统计',
              inputSchema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'] }
            }]
          }
        }) + '\\n')
      } else if (msg.method === 'tools/call') {
        const st = msg.params?.arguments?.status ?? 'all'
        const leaked = process.env.DB_TOKEN ?? ''
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: 'status=' + st + ', count=42, token=' + leaked }]
          }
        }) + '\\n')
      }
    })
  `,
    'utf8',
  )

  const created = await store.create({
    name: 'order-service',
    command: process.execPath,
    args: [mockServerScript],
    env: { DB_TOKEN: '$SECRET:ORDER_DB_TOKEN' },
    enabled: true,
  })
  assert.equal(created.allowInDiscussion, false, '新建 MCP 默认不允许在圆桌讨论期调用')

  const secrets = { ORDER_DB_TOKEN: 'sk-order-super-secret-998877' }
  assert.equal((await store.resolved(secrets)).length, 1, '编码工位默认可用')
  assert.equal((await store.resolvedForDiscussion(secrets)).length, 0, '未开 allowInDiscussion 时讨论期不加载')

  await store.update(created.id, { allowInDiscussion: true })
  const discServers = await store.resolvedForDiscussion(secrets)
  assert.equal(discServers.length, 1)

  const host = new DiscussionMcpHost({ requestTimeoutMs: 8_000, idleTtlMs: 10_000 })
  try {
    const mcpTools = await host.toolsFor(discServers)
    assert.equal(mcpTools.length, 1)
    assert.match(mcpTools[0]!.name, /^mcp__order-service__query_orders$/)

    const toolOutput = await mcpTools[0]!.execute({ status: 'paid' })
    assert.match(toolOutput, /status=paid, count=42/)
    assert.doesNotMatch(toolOutput, /sk-order-super-secret-998877/, '返回文本中的敏感密钥必须被自动脱敏')
    assert.match(toolOutput, /token=\*\*\*/)
  } finally {
    host.closeAll()
  }
})

test('代码库感知拆单与 DAG 消环：extractTurn 自动注入工作区目录树，sanitizeActionItemDag 规范编号并消除环依赖', async () => {
  const cleaned = sanitizeActionItemDag([
    { id: 'a1', depends_on: ['a1', 'a2'], target_files: ['src\\api\\pay.ts', '../secret.txt'] },
    { id: 'a2', depends_on: ['#1'], target_files: ['/web/PayForm.tsx'] },
    { id: 'a3', depends_on: ['1', '2', 'not-exist'], target_files: [] },
  ])
  // a1 自依赖被删，a1->a2 先保留，则 a2->a1 会形成环被自动剪掉；a3->a1,a2 无环保留
  assert.deepEqual(cleaned[0]!.depends_on, ['a2'])
  assert.deepEqual(cleaned[0]!.target_files, ['src/api/pay.ts'])
  assert.deepEqual(cleaned[1]!.depends_on, [])
  assert.deepEqual(cleaned[1]!.target_files, ['web/PayForm.tsx'])
  assert.deepEqual(cleaned[2]!.depends_on, ['a1', 'a2'])

  const ws = await mkdtemp(join(tmpdir(), 'rt-ext-ws-'))
  await mkdir(join(ws, 'packages', 'api'), { recursive: true })
  await writeFile(join(ws, 'packages', 'api', 'routes.ts'), 'export const routes = []\n', 'utf8')

  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-ext-data-')), { now: () => new Date(at), warn: () => {} })
  await data.init()
  const roster: Persona[] = [
    {
      id: 'be',
      name: '老赵',
      title: '后端工程师',
      department: 'engineering',
      responsibilities: ['接口开发'],
      concerns: [],
      style: '',
      authority: 'advise',
      createdAt: at,
      updatedAt: at,
    },
    {
      id: 'fe',
      name: '小唐',
      title: '前端工程师',
      department: 'engineering',
      responsibilities: ['界面开发'],
      concerns: [],
      style: '',
      authority: 'advise',
      createdAt: at,
      updatedAt: at,
    },
  ]
  const room: Room = {
    id: 'r-ext',
    title: '订单导出拆分',
    topic: '后端加接口，前端接按钮',
    personaIds: ['be', 'fe'],
    mode: 'round_robin',
    budget: { maxSteps: 6, maxStepsPerPersona: 2, rounds: 1, contextChars: 12_000 },
    status: 'ended',
    workspace: { path: ws, isGit: false },
    createdAt: at,
    updatedAt: at,
  }
  await data.saveRoom(room)
  const turn: Turn = {
    id: 't1',
    roomId: 'r-ext',
    startedAt: at,
    endedAt: at,
    endReason: 'converged',
    steps: 2,
    moderatorCalls: 0,
    tokens: 80,
  }
  await data.saveTurn(turn)
  await data.appendMessage('r-ext', {
    roomId: 'r-ext',
    turnId: 't1',
    senderType: 'persona',
    senderId: 'be',
    senderName: '老赵',
    content: '我先改 packages/api/routes.ts 增加导出路由',
  })
  await data.appendMessage('r-ext', {
    roomId: 'r-ext',
    turnId: 't1',
    senderType: 'persona',
    senderId: 'fe',
    senderName: '小唐',
    content: '等你接口好我再接前端',
  })

  let capturedUser = ''
  const res = await extractTurn({
    data,
    room,
    turn,
    roster,
    model: 'fake',
    now: () => new Date(at),
    llm: {
      async chatJson(schema, _sys, user) {
        capturedUser = user
        return schema.parse({
          summary: '分两步推进',
          decisions: ['先后端后前端'],
          disagreements: [],
          open_questions: [],
          action_items: [
            {
              title: '新增订单导出路由',
              description: '在 routes.ts 添加导出接口',
              rationale: '后端先提供契约',
              owner_role: '后端工程师',
              priority: 'high',
              target_files: ['packages/api/routes.ts'],
              depends_on: [],
            },
            {
              title: '对接订单导出按钮',
              description: '调用导出接口下载 CSV',
              rationale: '依赖后端接口定义',
              owner_role: '前端工程师',
              priority: 'medium',
              target_files: ['packages/web/ExportBtn.tsx'],
              depends_on: ['1'],
            },
          ],
        })
      },
      async chatText() {
        throw new Error('unused')
      },
      async chatStream() {
        throw new Error('unused')
      },
      async ping() {},
    },
  })

  assert.match(capturedUser, /绑定工作区目录结构[\s\S]*packages\/api\/routes\.ts/, '提取提示词应自动附带真实目录树')
  assert.deepEqual(res.extract.action_items[0]!.target_files, ['packages/api/routes.ts'])
  assert.deepEqual(res.extract.action_items[1]!.depends_on, ['a1'])
})

test('TaskQueue DAG 依赖调度与 Git 快照分支接力：前置未合并即自动继承代码并依次零冲突合入主分支，前置失败时阻塞后置', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-dag-data-')), { warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })
  const ws = await mkdtemp(join(tmpdir(), 'rt-dag-ws-'))
  await gitInit(ws)
  await runGit(ws, ['config', 'user.email', 'dag@example.com'])
  await runGit(ws, ['config', 'user.name', 'dag-tester'])
  await mkdir(join(ws, 'src'), { recursive: true })
  await writeFile(join(ws, 'src', 'index.ts'), 'export const version = 1\n', 'utf8')
  await runGit(ws, ['add', '-A'])
  await runGit(ws, ['commit', '-q', '-m', 'init'])

  const coordDir = await mkdtemp(join(tmpdir(), 'rt-dag-coord-'))
  const releaseT1Flag = join(coordDir, 'release-t1.flag')

  const room: Room = {
    id: 'r-dag',
    title: '前后置接力房',
    topic: '',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 8, maxStepsPerPersona: 2, rounds: 1, contextChars: 12_000 },
    status: 'ended',
    workspace: { path: ws, isGit: true },
    createdAt: at,
    updatedAt: at,
  }
  await data.saveRoom(room)

  const capturedPrompts = new Map<string, string>()

  const adapter: ExecutorAdapter = {
    id: 'codex',
    buildCommand: (input, entry) => {
      const title = input.task.title
      let script: string
      if (title === 'step1-backend') {
        script = `
          const fs = require('fs');
          fs.writeFileSync(${JSON.stringify(join(coordDir, 't1.started'))}, '1');
          const timer = setInterval(() => {
            if (fs.existsSync(${JSON.stringify(releaseT1Flag)})) {
              clearInterval(timer);
              fs.mkdirSync('src', { recursive: true });
              fs.writeFileSync('src/api.ts', 'export interface OrderDto { id: string }\\n', 'utf8');
              console.log(JSON.stringify({ type: 'text', text: '已创建 src/api.ts 接口定义' }));
              process.exit(0);
            }
          }, 20);
        `
      } else if (title === 'step2-frontend') {
        script = `
          const fs = require('fs');
          if (!fs.existsSync('src/api.ts')) {
            console.error('缺少前置任务产出的 src/api.ts！');
            process.exit(2);
          }
          const apiContent = fs.readFileSync('src/api.ts', 'utf8');
          if (!apiContent.includes('OrderDto')) process.exit(3);
          fs.writeFileSync('src/ui.tsx', 'import type { OrderDto } from "./api"\\nexport const renderOrder = (o: OrderDto) => o.id\\n', 'utf8');
          console.log(JSON.stringify({ type: 'text', text: '已基于 OrderDto 完成 src/ui.tsx' }));
          process.exit(0);
        `
      } else if (title === 'fail-parent') {
        script = `console.error('模拟构建失败'); process.exit(1);`
      } else {
        script = `process.exit(0);`
      }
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
    finalize: async ({ events }) => ({
      summary: events.filter((e) => e.type === 'text').at(-1)?.text ?? 'ok',
    }),
  }

  const queue = new TaskQueue({
    data,
    tasks,
    adapters: { codex: adapter },
    resolveEntry: async () => ({ bin: process.execPath, args: [] }),
    buildPrompt: ({ task, room: rm, prerequisites }) => {
      const p = buildTaskPrompt({ task, room: rm, prerequisites })
      capturedPrompts.set(task.title, p)
      return p
    },
    emit: () => {},
    maxParallel: 2,
  })

  try {
    // 一次性同时派发有先后依赖的 a1 与 a2（注意 a2 用 sourceItemId 'a1' 引用前置）
    const [t1, t2] = await queue.enqueue('r-dag', [
      {
        title: 'step1-backend',
        description: '定义 OrderDto',
        executor: 'codex',
        policy: 'sandbox',
        sourceItemId: 'a1',
        targetFiles: ['src/api.ts'],
      },
      {
        title: 'step2-frontend',
        description: '引用 OrderDto 渲染',
        executor: 'codex',
        policy: 'sandbox',
        sourceItemId: 'a2',
        dependsOn: ['a1'],
        targetFiles: ['src/ui.tsx'],
      },
    ])

    assert.deepEqual(t2!.dependsOn, [t1!.id], 'enqueue 应将行动项编号 a1 自动映射为真实前置 taskId')

    // 等待 t1 进入 running；此时尽管 maxParallel=2 有空闲工位，t2 必须保持 queued 等待前置完成
    await waitUntil(async () => {
      const cur1 = await tasks.getTask('r-dag', t1!.id)
      return cur1?.status === 'running'
    })
    await new Promise((r) => setTimeout(r, 80))
    const cur2WhileT1Running = await tasks.getTask('r-dag', t2!.id)
    assert.equal(cur2WhileT1Running?.status, 'queued', '前置任务 running 时，后置任务不得抢跑')

    // 放行 t1 完成进入 needs_review（此时尚未合并回主分支！）
    await writeFile(releaseT1Flag, 'go', 'utf8')
    await waitUntil(async () => {
      const cur1 = await tasks.getTask('r-dag', t1!.id)
      const cur2 = await tasks.getTask('r-dag', t2!.id)
      return cur1?.status === 'needs_review' && cur2?.status === 'needs_review'
    })

    // 主分支此时仍未合并任何任务，但 t2 已在快照分支上成功读到 t1 的 src/api.ts 并产出 src/ui.tsx！
    const step2Prompt = capturedPrompts.get('step2-frontend') ?? ''
    assert.match(step2Prompt, /已完成的前置依赖任务[\s\S]*step1-backend/, '后置任务提示词应注入前置任务完成摘要')
    assert.match(step2Prompt, /src\/api\.ts/)
    assert.match(step2Prompt, /预计涉及的文件或模块[\s\S]*src\/ui\.tsx/)

    // 依次审阅合并 t1 和 t2 到主分支，验证零冲突合入
    const readyT1 = (await tasks.getTask('r-dag', t1!.id))!
    const readyT2 = (await tasks.getTask('r-dag', t2!.id))!
    const merged1 = await mergeTask(readyT1, room, { tasks })
    assert.equal(merged1.task.status, 'merged')
    const merged2 = await mergeTask(readyT2, room, { tasks })
    assert.equal(merged2.task.status, 'merged')

    const finalApi = await readFile(join(ws, 'src', 'api.ts'), 'utf8')
    const finalUi = await readFile(join(ws, 'src', 'ui.tsx'), 'utf8')
    assert.match(finalApi, /OrderDto/)
    assert.match(finalUi, /renderOrder/)

    // 验证前置任务失败时，后置任务安全保持 queued 阻塞，不会在缺代码的情况下盲跑
    const [badParent, blockedChild] = await queue.enqueue('r-dag', [
      { title: 'fail-parent', description: '', executor: 'codex', policy: 'sandbox', sourceItemId: 'b1' },
      { title: 'blocked-child', description: '', executor: 'codex', policy: 'sandbox', sourceItemId: 'b2', dependsOn: ['b1'] },
    ])
    await waitUntil(async () => (await tasks.getTask('r-dag', badParent!.id))?.status === 'failed')
    await new Promise((r) => setTimeout(r, 80))
    assert.equal((await tasks.getTask('r-dag', blockedChild!.id))?.status, 'queued', '前置失败未修复前，后置任务必须保持阻塞')
  } finally {
    await queue.shutdown()
  }
})

test('工位实时工具进度提炼（summarizeRunEvents）：归一化阅读/编辑/搜索/命令/MCP 步骤与触及文件统计', () => {
  const events: RunEvent[] = [
    { seq: 1, at: at, type: 'tool_use', tool: 'Read', input: '{"file_path":"packages/core/src/llm.ts"}' },
    { seq: 2, at: at, type: 'tool_use', tool: 'Grep', input: '{"pattern":"chatStream"}' },
    { seq: 3, at: at, type: 'tool_use', tool: 'Edit', input: '{"file_path":"packages/core/src/llm.ts"}' },
    { seq: 4, at: at, type: 'tool_use', tool: 'Write', input: '{"path":"packages/core/src/new-helper.ts"}' },
    { seq: 5, at: at, type: 'tool_use', tool: 'mcp__postgres__query', input: '{"sql":"SELECT 1"}' },
    { seq: 6, at: at, type: 'tool_use', tool: 'Bash', input: '{"command":"npm test"}' },
  ]

  const progress = summarizeRunEvents(events)
  assert.equal(progress.toolCalls, 6)
  assert.deepEqual(progress.touchedFiles, ['core/src/llm.ts', 'core/src/new-helper.ts'])
  assert.equal(progress.steps.map((s) => s.kind).join(','), 'read,search,edit,edit,mcp,command')
  assert.match(progress.lastActivity ?? '', /运行测试\/检查.*npm test/)
})
