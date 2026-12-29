import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { LlmJsonError, createLlm, extractJsonBlock, parseJsonLoose, type CompleteRequest } from '../src/llm.js'

const Schema = z.object({ a: z.number() })
const cfg = { baseUrl: 'http://localhost:20128/v1', model: 'm' }

test('extractJsonBlock 取围栏内或首尾大括号之间', () => {
  assert.equal(extractJsonBlock('前言 ```json\n{"a":1}\n``` 后记'), '{"a":1}')
  assert.equal(extractJsonBlock('好的：{"a":1} 完'), '{"a":1}')
  assert.equal(extractJsonBlock('没有 json'), null)
})

test('parseJsonLoose 返回校验后的值或错误文本', () => {
  assert.deepEqual(parseJsonLoose(Schema, '{"a":1}'), { ok: true, value: { a: 1 } })
  const bad = parseJsonLoose(Schema, '{"a":"x"}')
  assert.equal(bad.ok, false)
})

test('chatJson 在 json 模式抛错时退回文本模式', async () => {
  const calls: CompleteRequest[] = []
  const llm = createLlm(cfg, {
    complete: async (req) => {
      calls.push(req)
      if (req.json) throw new Error('response_format unsupported')
      return '{"a": 2}'
    },
  })
  assert.deepEqual(await llm.chatJson(Schema, 'sys', 'user'), { a: 2 })
  assert.deepEqual(
    calls.map((c) => c.json),
    [true, false],
  )
})

test('chatJson 解析失败重试一次并附带错误', async () => {
  const calls: CompleteRequest[] = []
  const llm = createLlm(cfg, {
    complete: async (req) => {
      calls.push(req)
      return calls.length === 1 ? '我觉得是 {"a": "文字"}' : '{"a": 3}'
    },
  })
  assert.deepEqual(await llm.chatJson(Schema, 'sys', 'user'), { a: 3 })
  assert.equal(calls.length, 2)
  assert.match(calls[1].user, /无法解析/)
})

test('chatJson 两次失败抛 LlmJsonError', async () => {
  const llm = createLlm(cfg, { complete: async () => 'nope' })
  await assert.rejects(llm.chatJson(Schema, 's', 'u'), LlmJsonError)
})

test('ping 连不上时给出启动提示', async () => {
  const llm = createLlm(cfg, {
    complete: async () => '',
    fetchImpl: (async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch,
  })
  await assert.rejects(llm.ping(), /无法连接模型端点/)
})

test('extractJsonBlock 接受大写或其他围栏标签，跳过非 JSON 围栏', () => {
  assert.equal(extractJsonBlock('```JSON\n{"a":1}\n```'), '{"a":1}')
  assert.equal(extractJsonBlock('```ts\nconst x = 1\n```\n然后：```javascript\n{"a":2}\n```'), '{"a":2}')
})

test('chatJson 遇到非 400 的 API 错误直接抛出，不重试', async () => {
  const OpenAI = (await import('openai')).default
  const err = new OpenAI.APIError(401, { message: 'bad key' }, 'bad key', new Headers())
  let calls = 0
  const llm = createLlm(cfg, {
    complete: async () => {
      calls++
      throw err
    },
  })
  await assert.rejects(llm.chatJson(Schema, 's', 'u'), (e: unknown) => e === err)
  assert.equal(calls, 1)
})

test('chatJson json 模式可用但结构错时，重试仍用 json 模式', async () => {
  const calls: CompleteRequest[] = []
  const llm = createLlm(cfg, {
    complete: async (req) => {
      calls.push(req)
      return calls.length === 1 ? '{"a":"x"}' : '{"a":4}'
    },
  })
  assert.deepEqual(await llm.chatJson(Schema, 's', 'u'), { a: 4 })
  assert.deepEqual(
    calls.map((c) => c.json),
    [true, true],
  )
})

test('ping 对非 2xx 响应给出不同提示', async () => {
  const llm = createLlm(cfg, {
    complete: async () => '',
    fetchImpl: (async () => new Response('nope', { status: 401 })) as unknown as typeof fetch,
  })
  await assert.rejects(llm.ping(), /HTTP 401/)
  const ok = createLlm(cfg, {
    complete: async () => '',
    fetchImpl: (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch,
  })
  await ok.ping()
})

test('真实 OpenAI 调用显式带 stream:false；json 模式才带 response_format', async () => {
  const bodies: Record<string, unknown>[] = []
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    const completion = {
      id: 'x',
      object: 'chat.completion',
      created: 0,
      model: 'm',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"a":1}' } }],
    }
    return new Response(JSON.stringify(completion), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  const llm = createLlm(cfg, { fetchImpl })
  assert.equal(await llm.chatText('s', 'u'), '{"a":1}')
  assert.deepEqual(await llm.chatJson(Schema, 's', 'u'), { a: 1 })
  assert.equal(bodies.length, 2)
  assert.equal(bodies[0].stream, false)
  assert.equal('response_format' in bodies[0], false)
  assert.equal(bodies[1].stream, false)
  assert.deepEqual(bodies[1].response_format, { type: 'json_object' })
})

test('chatStream：发 stream:true，逐增量回调，拼出全文并取到 usage 与 model', async () => {
  const bodies: Record<string, unknown>[] = []
  const sse = [
    {
      id: 'c',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'glm-5.3',
      choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
    },
    {
      id: 'c',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'glm-5.3',
      choices: [{ index: 0, delta: { content: '你' }, finish_reason: null }],
    },
    {
      id: 'c',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'glm-5.3',
      choices: [{ index: 0, delta: { content: '好' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    },
  ]
  const body = sse.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n'
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as unknown as typeof fetch
  const llm = createLlm(cfg, { fetchImpl })
  const deltas: string[] = []
  const r = await llm.chatStream({
    system: 's',
    messages: [{ role: 'user', content: 'u' }],
    onDelta: (t) => deltas.push(t),
    model: 'ocg/glm-5.3',
    temperature: 0.7,
  })
  assert.deepEqual(deltas, ['你', '好'])
  assert.equal(r.text, '你好')
  assert.equal(r.model, 'glm-5.3')
  assert.deepEqual(r.usage, { prompt: 3, completion: 2 })
  assert.equal(bodies[0].stream, true)
  assert.equal(bodies[0].model, 'ocg/glm-5.3')
  assert.equal(bodies[0].temperature, 0.7)
  assert.deepEqual(bodies[0].messages, [
    { role: 'system', content: 's' },
    { role: 'user', content: 'u' },
  ])
})

test('chatStream：注入的 stream 实现被直接使用', async () => {
  const llm = createLlm(cfg, {
    stream: async (req) => {
      req.onDelta('x')
      return { text: 'x', model: 'fake' }
    },
  })
  const r = await llm.chatStream({ system: 's', messages: [], onDelta: () => {} })
  assert.deepEqual(r, { text: 'x', model: 'fake' })
})
