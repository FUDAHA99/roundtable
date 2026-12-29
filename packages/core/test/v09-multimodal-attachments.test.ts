import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildConvergencePrompt, buildModeratorPrompt, buildPersonaSystemPrompt, renderHistory } from '../src/engine/prompt.js'
import { RoomEngine } from '../src/engine/room-engine.js'
import type { ExecutorAdapter } from '../src/executor/adapter.js'
import { buildTaskPrompt } from '../src/executor/brief.js'
import { TaskQueue } from '../src/executor/queue.js'
import type { RunEventDraft } from '../src/executor/types.js'
import { KnowledgeService } from '../src/knowledge/service.js'
import type { LlmClient, StreamRequest } from '../src/llm.js'
import { McpStore } from '../src/executor/mcp.js'
import { gitInit, stagedFiles } from '../src/review/git.js'
import { exportCompanyBundle, importCompanyBundle } from '../src/store/company-bundle.js'
import { DataDir } from '../src/store/data-dir.js'
import { TaskStore } from '../src/store/task-store.js'
import { WorkflowStore } from '../src/workflow/store.js'

const at = '2026-12-14T10:30:00.000Z'
// 1x1 透明 PNG
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

test('图片附件校验、落盘与公司包导出导入完整带走', async () => {
  const dir1 = await mkdtemp(join(tmpdir(), 'rt-att-src-'))
  const data1 = new DataDir(dir1, { warn: () => {} })
  await data1.init()

  await assert.rejects(
    data1.saveAttachment('r1', { name: 'bad.svg', mime: 'image/svg+xml', data: Buffer.from('<svg/>') }),
    /只支持 PNG、JPG、WebP/,
  )
  await assert.rejects(data1.saveAttachment('r1', { name: 'empty.png', mime: 'image/png', data: Buffer.alloc(0) }), /不能为空/)
  await assert.rejects(
    data1.saveAttachment('r1', { name: 'huge.png', mime: 'image/png', data: Buffer.alloc(5 * 1024 * 1024 + 1, 1) }),
    /超过 5 MB/,
  )

  await data1.saveRoom({
    id: 'r1',
    title: 'UI 走查室',
    topic: '检查登录页截图排版',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 8, maxStepsPerPersona: 2, rounds: 1, contextChars: 12_000 },
    status: 'idle',
    createdAt: at,
    updatedAt: at,
  })
  const att = await data1.saveAttachment('r1', { name: 'login-ui.png', mime: 'image/png', data: TINY_PNG })
  assert.equal(att.mime, 'image/png')
  assert.equal(att.size, TINY_PNG.byteLength)

  await data1.appendMessage('r1', {
    roomId: 'r1',
    senderType: 'user',
    senderName: '你',
    content: '看看这张截图',
    attachments: [att],
  })

  const wf1 = new WorkflowStore(dir1, 'c1', { warn: () => {} })
  const mcp1 = new McpStore(dir1, { warn: () => {} })
  const kn1 = new KnowledgeService({ companyDir: dir1, data: data1 })
  await kn1.init()

  const bundle = await exportCompanyBundle({
    companyName: '测试公司',
    data: data1,
    workflows: wf1,
    mcp: mcp1,
    knowledge: kn1,
  })
  assert.equal(bundle.rooms?.[0]?.attachments.length, 1)

  const dir2 = await mkdtemp(join(tmpdir(), 'rt-att-dst-'))
  const data2 = new DataDir(dir2, { warn: () => {} })
  await data2.init()
  const wf2 = new WorkflowStore(dir2, 'c2', { warn: () => {} })
  const mcp2 = new McpStore(dir2, { warn: () => {} })
  const kn2 = new KnowledgeService({ companyDir: dir2, data: data2 })
  await kn2.init()

  await importCompanyBundle({
    rawBundle: bundle,
    createRuntime: async (name) => ({
      company: { id: 'c2', name, slug: 'c2', createdAt: at, updatedAt: at },
      data: data2,
      workflows: wf2,
      mcp: mcp2,
      knowledge: kn2,
    }),
  })

  const restored = await data2.readAttachment('r1', att)
  assert.ok(restored)
  assert.equal(Buffer.compare(restored, TINY_PNG), 0, '迁移导入后图片二进制完全一致')
})

test('多模态组装与纯文本降级：配置看图模型时向可用岗位发送 image_url，绑定其它纯文本模型的岗位仅收 [附图：…] 占位', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-vision-')), { warn: () => {} })
  await data.init()
  await data.savePersona({
    id: 'designer',
    name: '林设',
    title: '设计师',
    department: 'design',
    responsibilities: ['UI 评审'],
    concerns: ['排版'],
    style: '直观',
    authority: 'advise',
    createdAt: at,
    updatedAt: at,
  })
  await data.savePersona({
    id: 'backend',
    name: '周工',
    title: '后端工程师',
    department: 'engineering',
    responsibilities: ['接口实现'],
    concerns: ['稳定性'],
    style: '严谨',
    authority: 'execute',
    model: 'deepseek-chat', // 显式指定纯文本专有模型
    createdAt: at,
    updatedAt: at,
  })
  await data.saveRoom({
    id: 'r1',
    title: '截图评审',
    topic: '看截图找问题',
    personaIds: ['designer', 'backend'],
    deciderPersonaId: 'designer',
    mode: 'round_robin',
    budget: { maxSteps: 6, maxStepsPerPersona: 2, rounds: 1, contextChars: 12_000 },
    status: 'idle',
    createdAt: at,
    updatedAt: at,
  })

  const att = await data.saveAttachment('r1', { name: 'bug-shot.png', mime: 'image/png', data: TINY_PNG })

  const seenRequests: Array<{ model?: string; content: string; images?: StreamRequest['images'] }> = []
  const fakeLlm: LlmClient = {
    ping: async () => {},
    chatText: async () => '摘要',
    chatJson: async () => {
      throw new Error('unused')
    },
    chatStream: async (req) => {
      seenRequests.push({ model: req.model, content: req.messages[0]!.content, images: req.images })
      req.onDelta('收到图片意见')
      return { text: '收到图片意见', model: req.model ?? 'default' }
    },
  }

  const currentVisionModel = 'qwen-vl-max'
  const engine = new RoomEngine({
    data,
    llm: fakeLlm,
    prompts: {
      persona: buildPersonaSystemPrompt,
      convergence: buildConvergencePrompt,
      history: renderHistory,
      moderator: buildModeratorPrompt,
    },
    visionModel: () => currentVisionModel,
  })

  // 用户插话附带截图（无额外文字也可发送）
  const userMsg = await engine.interject('r1', '', [att])
  assert.equal(userMsg.attachments?.length, 1)

  await engine.start('r1')

  // 第 1 步：designer（无专有模型）自动使用 qwen-vl-max 并收到多模态 images（base64 data URL）
  assert.equal(seenRequests[0]?.model, 'qwen-vl-max')
  assert.match(seenRequests[0]?.content ?? '', /\[附图：bug-shot\.png\]/)
  assert.equal(seenRequests[0]?.images?.length, 1)
  assert.ok(seenRequests[0]?.images?.[0]?.url.startsWith('data:image/png;base64,'))

  // 第 2 步：backend（绑定了纯文本模型 deepseek-chat）不发 images，只收文字占位
  assert.equal(seenRequests[1]?.model, 'deepseek-chat')
  assert.equal(seenRequests[1]?.images, undefined)
  assert.match(seenRequests[1]?.content ?? '', /\[附图：bug-shot\.png\]/)
})

test('透传给编码工位：图片复制到 worktree 的 .roundtable/attachments/ 并写入任务提示词，且不进入 Git 暂存区', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-stage-att-')), { warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })
  const ws = await mkdtemp(join(tmpdir(), 'rt-stage-ws-'))
  await gitInit(ws)
  const room = await data.saveRoom({
    id: 'r1',
    title: '修 UI 走样',
    topic: '修按钮对齐',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 6, maxStepsPerPersona: 2, rounds: 1, contextChars: 12_000 },
    status: 'ended',
    workspace: { path: ws, isGit: true },
    createdAt: at,
    updatedAt: at,
  })

  const att = await data.saveAttachment('r1', { name: 'navbar-bug.png', mime: 'image/png', data: TINY_PNG })
  await data.appendMessage('r1', {
    roomId: 'r1',
    senderType: 'user',
    senderName: '你',
    content: '导航栏错位如图',
    attachments: [att],
  })

  let capturedPrompt = ''
  // 假 agent：从提示词里提取 `.roundtable/attachments/...` 路径，打开验证字节长度，再改一个业务文件 fix.css
  const adapter: ExecutorAdapter = {
    id: 'codex',
    buildCommand: (input, entry) => ({
      bin: entry.bin,
      args: [
        '-e',
        `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
          const fs = require('fs');
          const m = s.match(/\`(\\.roundtable\\/attachments\\/[^\`]+)\`/);
          if (!m) { console.error('no attachment path in prompt'); process.exit(2); }
          const bytes = fs.readFileSync(m[1]);
          fs.writeFileSync('fix.css', '/* read ' + bytes.length + ' bytes */\\n');
          console.log(JSON.stringify({ type: 'text', text: '已参考截图修复 fix.css' }));
        })`,
      ],
      stdin: input.prompt,
    }),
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

  const queue = new TaskQueue({
    data,
    tasks,
    adapters: { codex: adapter },
    resolveEntry: async () => ({ bin: process.execPath, args: [] }),
    buildPrompt: ({ task, room: r, instruction, attachments }) => {
      capturedPrompt = buildTaskPrompt({ task, room: r, instruction, attachments })
      return capturedPrompt
    },
    emit: () => {},
  })

  try {
    const [t] = await queue.enqueue('r1', [{ title: '按截图修导航栏', description: '对齐右侧按钮', executor: 'codex', policy: 'sandbox' }])
    const t0 = Date.now()
    while ((await tasks.getTask('r1', t!.id))?.status !== 'needs_review') {
      if (Date.now() - t0 > 15_000) throw new Error('等待任务完成超时')
      await new Promise((r) => setTimeout(r, 25))
    }
    const done = (await tasks.getTask('r1', t!.id))!
    assert.match(capturedPrompt, /## 讨论附图/)
    assert.match(capturedPrompt, /navbar-bug\.png/)
    const css = await readFile(join(done.worktreePath!, 'fix.css'), 'utf8')
    assert.match(css, new RegExp(`read ${TINY_PNG.byteLength} bytes`))
    // 验证 .roundtable/attachments/ 被 info/exclude 排除，只暂存了业务文件 fix.css
    const staged = await stagedFiles(done.worktreePath!)
    assert.deepEqual(
      staged.map((f) => f.path),
      ['fix.css'],
    )
    assert.equal(room.id, 'r1')
  } finally {
    await queue.shutdown()
  }
})
