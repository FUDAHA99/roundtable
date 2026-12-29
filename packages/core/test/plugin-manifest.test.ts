import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  collectSecretRefs,
  isValidPluginId,
  parseManifest,
  PluginExecutorSchema,
  PluginKnowledgePresetSchema,
  PluginManifestSchema,
  PluginMcpServerSchema,
  qualifiedId,
} from '../src/plugins/index.js'

const fixture = JSON.parse(await readFile(new URL('./fixtures/plugins/acme-tools/plugin.json', import.meta.url), 'utf8'))

test('示例清单覆盖六类扩展点，JSON 与对象解析一致，补齐嵌套缺省值', () => {
  const result = parseManifest(JSON.stringify(fixture))
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(parseManifest(fixture), result)
  for (const items of Object.values(result.manifest.provides)) assert.equal(items.length, 1)
  const provides = result.manifest.provides
  assert.equal(provides.executors[0].output, 'text')
  assert.equal(provides.executors[0].timeoutMinutes, 30)
  assert.deepEqual(provides.executors[0].env, {})
  assert.equal(provides.personaPacks[0].description, '')
  assert.equal(provides.personaPacks[0].personas[0].authority, 'advise')
  assert.equal(provides.personaPacks[0].templates[0].budget.maxSteps, 24)
  assert.equal(provides.workflowPresets[0].steps.enqueue.mode, 'confirm')
  assert.equal(provides.workflowPresets[0].steps.review.mode, 'manual')
  assert.equal(provides.workflowPresets[0].steps.digest.enabled, true)
  const minimal = PluginManifestSchema.parse({ id: 'minimal', name: '最小插件', version: '1' })
  assert.equal(minimal.description, '')
  for (const items of Object.values(minimal.provides)) assert.deepEqual(items, [])
  assert.deepEqual(PluginExecutorSchema.parse({ id: 'echo', name: '回显', command: 'node' }), {
    id: 'echo',
    name: '回显',
    command: 'node',
    args: [],
    promptVia: 'stdin',
    output: 'text',
    timeoutMinutes: 30,
    env: {},
  })
  assert.deepEqual(PluginMcpServerSchema.parse({ id: 'db', name: '数据库', command: 'node' }), {
    id: 'db',
    name: '数据库',
    command: 'node',
    args: [],
    env: {},
  })
})

const invalidCases: [string, (value: typeof fixture) => void, string][] = [
  [
    '坏 id',
    (v) => {
      v.id = '../escape'
    },
    'id',
  ],
  [
    '缺 version',
    (v) => {
      delete v.version
    },
    'version',
  ],
  [
    '未知 promptVia',
    (v) => {
      v.provides.executors[0].promptVia = 'unknown'
    },
    'provides.executors[0].promptVia',
  ],
  [
    '知识类型不匹配',
    (v) => {
      v.provides.knowledgePresets[0].kind = 'folder'
    },
    'provides.knowledgePresets[0].folder',
  ],
  ...(['executors', 'mcpServers', 'personaPacks', 'notifiers'] as const).map((kind): [string, (value: typeof fixture) => void, string] => [
    `${kind} 重复 id`,
    (v) => {
      v.provides[kind].push(structuredClone(v.provides[kind][0]))
    },
    `provides.${kind}[1].id`,
  ]),
  [
    '包内岗位重复',
    (v) => {
      v.provides.personaPacks[0].personas.push(v.provides.personaPacks[0].personas[0])
    },
    'provides.personaPacks[0].personas[2].id',
  ],
  [
    '包内模板重复',
    (v) => {
      v.provides.personaPacks[0].templates.push(v.provides.personaPacks[0].templates[0])
    },
    'provides.personaPacks[0].templates[1].id',
  ],
  [
    '模板岗位不存在',
    (v) => {
      v.provides.personaPacks[0].templates[0].personaIds = ['missing']
    },
    'provides.personaPacks[0].templates[0].personaIds[0]',
  ],
  [
    '主持岗位不存在',
    (v) => {
      v.provides.personaPacks[0].templates[0].moderatorPersonaId = 'missing'
    },
    'provides.personaPacks[0].templates[0].moderatorPersonaId',
  ],
  [
    '决策岗位不存在',
    (v) => {
      v.provides.personaPacks[0].templates[0].deciderPersonaId = 'missing'
    },
    'provides.personaPacks[0].templates[0].deciderPersonaId',
  ],
]
for (const [name, mutate, path] of invalidCases) {
  test(`清单拒绝${name}，错误含中文及字段路径`, () => {
    const input = structuredClone(fixture)
    mutate(input)
    const result = parseManifest(input)
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.ok(
      result.errors.some((error) => error.includes(path)),
      result.errors.join('\n'),
    )
    assert.match(result.errors.join('\n'), /[\u4e00-\u9fff]/)
  })
}

test('JSON 语法错误与非对象输入返回根路径错误', () => {
  for (const input of ['{broken', null, 1, []]) {
    const result = parseManifest(input)
    assert.equal(result.ok, false)
    if (!result.ok) assert.ok(result.errors[0].includes('$'))
  }
})

test('不同扩展点可以使用相同 id；岗位不能跨包引用', () => {
  const input = structuredClone(fixture)
  input.provides.mcpServers[0].id = input.provides.executors[0].id
  assert.equal(parseManifest(input).ok, true)
  input.provides.personaPacks.push({ id: 'other', name: '其他岗位包', personas: [input.provides.personaPacks[0].personas.pop()] })
  assert.equal(parseManifest(input).ok, false)
})

test('三种知识预置要求各自字段，保留目录匹配规则', () => {
  for (const kind of ['folder', 'url', 'text'] as const) {
    assert.equal(PluginKnowledgePresetSchema.safeParse({ kind, name: '知识' }).success, false)
  }
  for (const value of [
    { kind: 'folder', name: '目录', folder: { path: './docs', include: ['**/*.md'], exclude: ['node_modules'] } },
    { kind: 'url', name: '网页', url: { href: 'https://example.com' } },
    { kind: 'text', name: '文本', text: { content: '产品说明' } },
  ])
    assert.deepEqual(PluginKnowledgePresetSchema.parse(value), value)
})

test('密钥引用跨 env、通知地址与嵌套数组收集，去重排序，只匹配完整引用', () => {
  const manifest = PluginManifestSchema.parse(fixture)
  manifest.provides.mcpServers[0].env = {
    DB_URL: '$secret:DB_URL',
    AGAIN: '$secret:FEISHU_WEBHOOK',
    BAD: '$secret:lowercase',
    PREFIX: 'prefix $secret:IGNORE',
  }
  manifest.provides.executors[0].env.KEY = '$secret:API_KEY'
  manifest.provides.executors[0].args.push('$secret:ARG_KEY', '$secret:BAD-KEY', '$secret:9BAD', '$secret:')
  assert.deepEqual(collectSecretRefs(manifest), ['API_KEY', 'ARG_KEY', 'DB_URL', 'FEISHU_WEBHOOK'])
})

test('插件 id 边界与全局 id', () => {
  for (const id of ['acme-tools', 'a0', 'a'.repeat(41)]) assert.equal(isValidPluginId(id), true)
  for (const id of ['', 'a', 'a'.repeat(42), '-acme', 'Acme', 'acme_tools', '../acme', 'a/b', 'a\\b'])
    assert.equal(isValidPluginId(id), false)
  assert.equal(qualifiedId('acme-tools', 'echo'), 'plugin:acme-tools:echo')
})
