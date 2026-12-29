import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PRESET_PERSONAS, PRESET_TEMPLATES, presetPersonaById } from '../src/engine/presets.js'
import { BudgetSchema, PersonaSchema, TeamTemplateSchema } from '../src/engine/types.js'

const timestamp = '2026-09-30T00:00:00.000Z'

test('预置岗位包含 14 个唯一 id，岗位身份与权限符合约定', () => {
  assert.equal(PRESET_PERSONAS.length, 14)
  assert.equal(new Set(PRESET_PERSONAS.map((persona) => persona.id)).size, 14)
  assert.deepEqual(
    PRESET_PERSONAS.map(({ id, name, title, department, authority, defaultExecutor }) => [
      id,
      name,
      title,
      department,
      authority,
      defaultExecutor,
    ]),
    [
      ['ceo', '方总', 'CEO / 创始人', 'management', 'decide', 'human'],
      ['pm', '林珊', '项目经理', 'management', 'advise', 'human'],
      ['product', '周然', '产品经理', 'product', 'advise', 'claude'],
      ['designer', '苏雨', '产品设计师', 'design', 'advise', 'claude'],
      ['architect', '陈工', '技术负责人 / 架构师', 'engineering', 'advise', 'codex'],
      ['backend', '老赵', '后端工程师', 'engineering', 'execute', 'codex'],
      ['frontend', '小唐', '前端工程师', 'engineering', 'execute', 'claude'],
      ['devops', '阿坤', '运维 / DevOps', 'engineering', 'execute', 'codex'],
      ['qa', '何静', '测试工程师', 'quality', 'execute', 'claude'],
      ['growth', '秦朗', '市场 / 增长', 'growth', 'advise', 'human'],
      ['ops', '王姐', '运营 / 客服', 'operations', 'advise', 'human'],
      ['finance', '顾会计', '财务 / 合规', 'finance_legal', 'advise', 'human'],
      ['user_rep', '用户小李', '用户代表', 'external', 'advise', 'human'],
      ['red_team', '老魏', '风险官（唱反调）', 'external', 'advise', 'human'],
    ],
  )
})

test('全部预置岗位通过 schema 校验且职责、关注点与时间戳完整', () => {
  for (const persona of PRESET_PERSONAS) {
    assert.deepEqual(PersonaSchema.parse(persona), persona)
    assert.ok(persona.responsibilities.length >= 3 && persona.responsibilities.length <= 5, persona.id)
    assert.ok(persona.concerns.length >= 3 && persona.concerns.length <= 5, persona.id)
    assert.ok(persona.style.length > 0, persona.id)
    assert.equal(persona.createdAt, timestamp)
    assert.equal(persona.updatedAt, timestamp)
  }
})

test('预置模板包含 5 个唯一 id 且阵容、主持、拍板和模式符合约定', () => {
  assert.equal(PRESET_TEMPLATES.length, 5)
  assert.equal(new Set(PRESET_TEMPLATES.map((template) => template.id)).size, 5)
  assert.deepEqual(
    PRESET_TEMPLATES.map(({ id, name, personaIds, moderatorPersonaId, deciderPersonaId, mode }) => [
      id,
      name,
      personaIds,
      moderatorPersonaId,
      deciderPersonaId,
      mode,
    ]),
    [
      ['dev_squad', '产品研发小队', ['pm', 'product', 'architect', 'backend', 'frontend', 'qa'], 'pm', 'product', 'moderator'],
      ['tech_review', '技术评审', ['architect', 'backend', 'frontend', 'devops', 'qa', 'red_team'], 'architect', 'architect', 'moderator'],
      ['all_hands', '初创公司全员会', ['ceo', 'pm', 'product', 'architect', 'growth', 'finance', 'red_team'], 'pm', 'ceo', 'moderator'],
      ['release_check', '上线前检查', ['pm', 'qa', 'devops', 'finance', 'ops', 'red_team'], 'pm', 'pm', 'round_robin'],
      ['incident_review', '用户问题复盘', ['product', 'ops', 'user_rep', 'backend', 'qa'], 'product', 'product', 'round_robin'],
    ],
  )
})

test('全部预置模板通过 schema 校验并使用独立的默认预算', () => {
  for (const template of PRESET_TEMPLATES) {
    assert.deepEqual(TeamTemplateSchema.parse(template), template)
    assert.equal(template.builtin, true)
    assert.deepEqual(template.budget, BudgetSchema.parse({}))
    assert.ok(template.description.length > 0, template.id)
    assert.equal(template.createdAt, timestamp)
    assert.equal(template.updatedAt, timestamp)
  }
  assert.equal(new Set(PRESET_TEMPLATES.map((template) => template.budget)).size, 5)
})

test('模板引用的岗位均存在且主持人与拍板人在阵容中', () => {
  const personaIds = new Set(PRESET_PERSONAS.map((persona) => persona.id))
  for (const template of PRESET_TEMPLATES) {
    for (const id of template.personaIds) assert.ok(personaIds.has(id), `${template.id}: ${id}`)
    assert.equal(new Set(template.personaIds).size, template.personaIds.length)
    assert.ok(template.moderatorPersonaId)
    assert.ok(template.deciderPersonaId)
    assert.ok(personaIds.has(template.moderatorPersonaId))
    assert.ok(personaIds.has(template.deciderPersonaId))
    assert.ok(template.personaIds.includes(template.moderatorPersonaId))
    assert.ok(template.personaIds.includes(template.deciderPersonaId))
  }
})

test('presetPersonaById 按 id 查找岗位且未知 id 返回 undefined', () => {
  for (const persona of PRESET_PERSONAS) {
    assert.equal(presetPersonaById(persona.id), persona)
  }
  assert.equal(presetPersonaById('missing_persona'), undefined)
  assert.equal(presetPersonaById(''), undefined)
})
