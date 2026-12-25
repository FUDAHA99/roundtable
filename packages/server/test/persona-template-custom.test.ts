import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LlmClient } from '@roundtable/core/llm'
import { companyApp, stubLlm } from './helpers/company-app.js'

test('岗位与模板自定义增强：支持 null 清空可选字段，以及 AI 一句话生成角色草稿', async () => {
  const mockLlm: LlmClient = {
    ...stubLlm,
    async chatJson(schema, _system, user) {
      assert.match(user, /跨境税务顾问/)
      return schema.parse({
        name: '沈顾问',
        title: '跨境税务与合规顾问',
        department: 'finance_legal',
        responsibilities: ['核算海外消费税与增值税代扣阈值', '审查跨境订阅退款条款'],
        concerns: ['各司法辖区免税销售额红线', '递延收入退费现金流风险'],
        style: '严谨克制、言必引税法条款与安全边际',
        authority: 'advise',
      })
    },
  }

  let ready = false
  const { json, base, rt } = await companyApp({
    llm: mockLlm,
    llmReady: async () => ready,
  })

  // 1. 未配置讨论模型时，AI 生成角色返回 409 llm_not_configured
  const blocked = await json(`${base}/personas/generate`, 'POST', { prompt: '懂日本消费税的跨境税务顾问' })
  assert.equal(blocked.status, 409)
  assert.equal((await blocked.json()).code, 'llm_not_configured')

  // 2. 配置好模型后，AI 一句话生成结构化岗位草稿
  ready = true
  const genRes = await json(`${base}/personas/generate`, 'POST', { prompt: '懂日本消费税的跨境税务顾问' })
  assert.equal(genRes.status, 200)
  const { draft } = await genRes.json()
  assert.equal(draft.name, '沈顾问')
  assert.equal(draft.department, 'finance_legal')
  assert.equal(draft.responsibilities.length, 2)

  // 3. 创建带全套可选覆盖项的岗位，再通过 PUT null 彻底清空还原默认
  const createdRes = await json(`${base}/personas`, 'POST', {
    ...draft,
    defaultExecutor: 'claude',
    model: 'deepseek-reasoner',
    temperature: 0.4,
    systemPrompt: '你是专属覆盖提示词',
  })
  assert.equal(createdRes.status, 201)
  const persona = await createdRes.json()
  assert.equal(persona.defaultExecutor, 'claude')
  assert.equal(persona.model, 'deepseek-reasoner')
  assert.equal(persona.temperature, 0.4)
  assert.equal(persona.systemPrompt, '你是专属覆盖提示词')

  const clearedRes = await json(`${base}/personas/${persona.id}`, 'PUT', {
    defaultExecutor: null,
    model: null,
    temperature: null,
    systemPrompt: null,
  })
  assert.equal(clearedRes.status, 200)
  const clearedPersona = await clearedRes.json()
  assert.equal(clearedPersona.defaultExecutor, undefined)
  assert.equal(clearedPersona.model, undefined)
  assert.equal(clearedPersona.temperature, undefined)
  assert.equal(clearedPersona.systemPrompt, undefined)

  // 4. 创建带主持人与拍板人的团队模板，再通过 PUT null 清空主持人与拍板人
  const tplRes = await json(`${base}/templates`, 'POST', {
    name: '海外合规评审组',
    description: '跨境财税专项',
    personaIds: [persona.id],
    moderatorPersonaId: persona.id,
    deciderPersonaId: persona.id,
    mode: 'moderator',
    budget: { maxSteps: 16, maxStepsPerPersona: 4, rounds: 2, contextChars: 24000 },
  })
  assert.equal(tplRes.status, 201)
  const tpl = await tplRes.json()
  assert.equal(tpl.builtin, false)
  assert.equal(tpl.moderatorPersonaId, persona.id)

  const clearedTplRes = await json(`${base}/templates/${tpl.id}`, 'PUT', {
    moderatorPersonaId: null,
    deciderPersonaId: null,
  })
  assert.equal(clearedTplRes.status, 200)
  const clearedTpl = await clearedTplRes.json()
  assert.equal(clearedTpl.moderatorPersonaId, undefined)
  assert.equal(clearedTpl.deciderPersonaId, undefined)

  await rt.shutdown()
})
