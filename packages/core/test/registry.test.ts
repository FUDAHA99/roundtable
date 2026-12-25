import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adaptersOf, createRegistries, registerBuiltinExecutors, Registry } from '../src/registry/index.js'

test('注册表：登记、重复拒绝、replace 覆盖、注销、按登记顺序列举', () => {
  const r = new Registry<{ id: string; v: number }>('测试')
  r.register({ id: 'a', v: 1 })
  r.register({ id: 'b', v: 2 })
  assert.throws(() => r.register({ id: 'a', v: 3 }), /已有 id 为 a/)
  r.register({ id: 'a', v: 3 }, { replace: true })
  assert.equal(r.get('a')?.v, 3)
  assert.deepEqual(
    r.list().map((x) => x.id),
    ['a', 'b'],
  )
  assert.equal(r.unregister('b'), true)
  assert.equal(r.unregister('b'), false)
  assert.equal(r.size, 1)
  assert.throws(() => r.register({ id: '', v: 0 }), /缺少 id/)
})

test('五个注册表就位；内置五家执行者登记后能导出给队列用的 adapters 表', () => {
  const regs = createRegistries()
  assert.deepEqual(Object.keys(regs).sort(), ['executors', 'knowledgeLoaders', 'notifiers', 'triggers', 'workflowSteps'])
  registerBuiltinExecutors(regs.executors)
  assert.deepEqual(
    regs.executors.list().map((d) => d.id),
    ['claude', 'codex', 'opencode', 'gemini', 'qwen', 'cursor', 'copilot', 'aider'],
  )
  assert.ok(regs.executors.list().every((d) => d.source.kind === 'builtin' && d.adapter.id === d.id))
  // 重复登记内置不报错（replace）
  registerBuiltinExecutors(regs.executors)
  const adapters = adaptersOf(regs.executors)
  assert.equal(adapters.codex?.id, 'codex')
  assert.equal(adapters.gemini?.id, 'gemini')
  assert.equal(adapters.qwen?.id, 'qwen')
  assert.equal(regs.executors.get('gemini')?.name, 'Gemini CLI')
  assert.equal(regs.executors.get('qwen')?.name, 'Qwen Code')
  assert.equal(regs.knowledgeLoaders.size, 0)
})
