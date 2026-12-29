import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { listRoomExtracts, type RoomExtract } from '../src/engine/session.js'
import { BudgetSchema } from '../src/engine/types.js'
import { McpStore } from '../src/executor/mcp.js'
import { KnowledgeService } from '../src/knowledge/service.js'
import { EXTRACT_FILE, writeAtomic } from '../src/store.js'
import { CompanyBundleError, companyBundleFilename, exportCompanyBundle, importCompanyBundle } from '../src/store/company-bundle.js'
import { CompanyStore } from '../src/store/company-store.js'
import { DataDir } from '../src/store/data-dir.js'
import { WorkflowStore } from '../src/workflow/store.js'

test('exportCompanyBundle & importCompanyBundle：完整保留档案/岗位记忆/房间历史，自动轮换 Webhook 令牌且不裸出密钥', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rt-bundle-'))
  try {
    const store = new CompanyStore(root)
    const srcCompany = await store.create('极星工作室')
    const srcDir = store.dirOf(srcCompany.id)
    const srcData = new DataDir(srcDir)
    await srcData.init()
    const srcWf = new WorkflowStore(srcDir, srcCompany.id)
    const srcMcp = new McpStore(srcDir)
    const srcKn = new KnowledgeService({ companyDir: srcDir, data: srcData })
    await srcKn.init()

    await srcData.writeProfile('# 极星工作室\n专注开发者效率工具')
    await srcData.savePersona({
      id: 'p-arch',
      name: '老周',
      title: '架构师',
      department: 'engineering',
      responsibilities: ['系统设计'],
      concerns: ['可维护性'],
      style: '简洁直接',
      authority: 'decide',
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z',
    })
    await srcData.writePersonaMemory('p-arch', '- 偏好 SQLite 单文件与零外部依赖\n')
    await srcData.saveTemplate({
      id: 'tpl-core',
      name: '核心架构评审',
      description: '单人快速过方案',
      personaIds: ['p-arch'],
      moderatorPersonaId: 'p-arch',
      mode: 'moderator',
      budget: BudgetSchema.parse({}),
      builtin: false,
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z',
    })

    const wfCreated = await srcWf.create({
      name: 'GitHub Issue 评审流',
      description: '收到 Issue 自动开会',
      trigger: { kind: 'webhook', filter: 'github_issue_opened' },
      steps: {
        meeting: {
          templateId: 'tpl-core',
          topicTemplate: '评审 Issue：{{input}}',
          workspacePath: 'C:\\local\\secret-repo',
        },
        extract: { enabled: true },
        enqueue: { mode: 'confirm', secrets: ['GITHUB_TOKEN'] },
        review: { mode: 'manual' },
        digest: { enabled: true },
      },
      enabled: true,
    })
    assert.equal(wfCreated.trigger.kind, 'webhook')
    const oldToken = wfCreated.trigger.kind === 'webhook' ? wfCreated.trigger.token : ''
    assert.ok(oldToken && oldToken.length >= 16)

    await srcMcp.create({
      name: 'github-mcp',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: '$secret:GH_MCP_PAT' },
      enabled: true,
    })

    await srcKn.createSource({
      kind: 'text',
      name: '产品定位卡',
      text: { content: '面向一人公司的圆桌决策与编码执行引擎' },
      enabled: true,
    })
    await srcKn.idle()

    const room = await srcData.saveRoom({
      id: 'room-1',
      title: 'v0.5 跨端迁移方案',
      topic: '如何安全迁移公司空间',
      personaIds: ['p-arch'],
      mode: 'moderator',
      budget: BudgetSchema.parse({}),
      status: 'running',
      workspace: { path: 'C:\\local\\secret-repo', isGit: true },
      currentTurnId: 'turn-1',
      createdAt: '2026-12-03T01:00:00.000Z',
      updatedAt: '2026-12-03T02:00:00.000Z',
    })
    await srcData.saveTurn({
      id: 'turn-1',
      roomId: room.id,
      startedAt: '2026-12-03T01:05:00.000Z',
      endedAt: '2026-12-03T01:20:00.000Z',
      endReason: 'converged',
      steps: 2,
      moderatorCalls: 1,
      tokens: 300,
      sessionId: '2026-12-03-v05',
    })
    await srcData.appendMessage(room.id, {
      roomId: room.id,
      turnId: 'turn-1',
      senderType: 'persona',
      senderId: 'p-arch',
      senderName: '老周',
      content: 'Webhook 令牌在导出时必须剥离并在导入端重新生成。',
    })
    const extract: RoomExtract = {
      roomId: room.id,
      turnId: 'turn-1',
      sessionId: '2026-12-03-v05',
      summary: '确定导出单 JSON 迁移包并剥离敏感凭据。',
      decisions: ['不裸出 secrets.key 明文，导入后返回 requiredSecrets'],
      disagreements: [],
      open_questions: [],
      action_items: [],
      model: 'test',
      extracted_at: '2026-12-03T01:21:00.000Z',
    }
    const sessionDir = srcData.sessionDir(room.id, '2026-12-03-v05')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(sessionDir, { recursive: true })
    await writeAtomic(join(sessionDir, EXTRACT_FILE), JSON.stringify(extract, null, 2))

    assert.equal(companyBundleFilename('极星工作室'), '极星工作室.roundtable-company.json')

    const bundle = await exportCompanyBundle({
      companyName: srcCompany.name,
      data: srcData,
      workflows: srcWf,
      mcp: srcMcp,
      knowledge: srcKn,
      secretNames: ['STRIPE_LIVE_KEY'],
      includeRooms: true,
    })

    // 确认导出包内无原 Webhook 令牌与本机路径
    const serialized = JSON.stringify(bundle)
    assert.ok(!serialized.includes(oldToken!))
    assert.ok(!serialized.includes('secret-repo'))

    const imported = await importCompanyBundle({
      rawBundle: bundle,
      existingCompanyNames: ['极星工作室'],
      createRuntime: async (name) => {
        const dstCompany = await store.create(name)
        const dstDir = store.dirOf(dstCompany.id)
        const dstData = new DataDir(dstDir)
        await dstData.init()
        // 模拟新建公司默认带有一个多余预置岗位，验证导入后会被清理对齐
        await dstData.savePersona({
          id: 'preset-extra',
          name: '多余岗位',
          title: '测试',
          department: 'product',
          responsibilities: [],
          concerns: [],
          style: '',
          authority: 'advise',
          createdAt: '2026-12-03T00:00:00.000Z',
          updatedAt: '2026-12-03T00:00:00.000Z',
        })
        const dstWf = new WorkflowStore(dstDir, dstCompany.id)
        const dstMcp = new McpStore(dstDir)
        const dstKn = new KnowledgeService({ companyDir: dstDir, data: dstData })
        await dstKn.init()
        return { company: dstCompany, data: dstData, workflows: dstWf, mcp: dstMcp, knowledge: dstKn }
      },
    })

    assert.equal(imported.company.name, '极星工作室（导入）')
    assert.deepEqual(imported.requiredSecrets, ['GH_MCP_PAT', 'GITHUB_TOKEN', 'STRIPE_LIVE_KEY'])
    assert.deepEqual(imported.imported, {
      personas: 1,
      templates: 1,
      workflows: 1,
      mcpServers: 1,
      knowledgeSources: 1,
      rooms: 1,
    })

    const dstDir = store.dirOf(imported.company.id)
    const dstData = new DataDir(dstDir)
    assert.equal(await dstData.readProfile(), '# 极星工作室\n专注开发者效率工具')
    assert.deepEqual(
      (await dstData.listPersonas()).map((p) => p.id),
      ['p-arch'],
    )
    assert.match(await dstData.readPersonaMemory('p-arch'), /SQLite/)

    const dstRooms = await dstData.listRooms()
    assert.equal(dstRooms.length, 1)
    assert.equal(dstRooms[0]!.status, 'ended')
    assert.equal(dstRooms[0]!.workspace, undefined)
    const dstMsgs = await dstData.readMessages('room-1')
    assert.equal(dstMsgs.length, 1)
    assert.match(dstMsgs[0]!.content, /Webhook 令牌/)
    const dstExtracts = await listRoomExtracts(dstData, 'room-1')
    assert.equal(dstExtracts.length, 1)

    const dstWfs = await new WorkflowStore(dstDir, imported.company.id).list()
    assert.equal(dstWfs.length, 1)
    assert.equal(dstWfs[0]!.trigger.kind, 'webhook')
    if (dstWfs[0]!.trigger.kind === 'webhook') {
      assert.ok(dstWfs[0]!.trigger.token && dstWfs[0]!.trigger.token !== oldToken)
    }

    // 恶意路径穿越实体 ID 必须被拒绝
    const malicious = structuredClone(bundle)
    malicious.personas[0]!.persona.id = '../evil'
    await assert.rejects(
      () =>
        importCompanyBundle({
          rawBundle: malicious,
          createRuntime: async () => {
            throw new Error('不应执行到这里')
          },
        }),
      (err: unknown) => err instanceof CompanyBundleError && err.code === 'invalid_bundle',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
