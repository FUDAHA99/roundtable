import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  QUNICA_EMAIL_ENV,
  QUNICA_PASSWORD_ENV,
  QunicaError,
  createQunicaSource,
  hasQunicaCredentials,
  postGroupMessage,
  qunicaLogin,
  resolveQunicaToken,
} from '../src/source/qunica.js'

// ---------- 假 fetch：按 "METHOD /path" 路由，记录每次调用 ----------
type Call = { url: string; method: string; headers: Record<string, string>; body?: unknown }
type Handler = (call: Call, url: URL) => unknown
type Routes = Record<string, unknown>

function fakeFetch(routes: Routes) {
  const calls: Call[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v
    const call: Call = {
      url: url.toString(),
      method: init?.method ?? 'GET',
      headers,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    }
    calls.push(call)
    const key = `${call.method} ${url.pathname.replace(/^\/api\/v2/, '')}`
    if (!(key in routes)) return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 })
    const v = routes[key]
    const out = typeof v === 'function' ? (v as Handler)(call, url) : v
    if (out instanceof Response) return out
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

const base = 'http://127.0.0.1:8765'
const roomRoutes: Routes = {
  'GET /groups/g1': { id: 'g1', name: '支付方案' },
  'GET /groups/g1/members': [{ user_id: 'u1', display_name: '张明' }],
  'GET /agents': [
    { id: 'ag-mod', name: '主持人' },
    { id: 'ag-eng', name: '技术视角' },
  ],
}
function msg(id: string, sender_type: string, sender_id: string | null, content: unknown, at: string, message_type = 'text') {
  return { id, group_id: 'g1', thread_id: null, sender_type, sender_id, message_type, content, created_at: at }
}
function messageCalls(calls: Call[]) {
  return calls.filter((c) => c.method === 'GET' && c.url.includes('/messages'))
}
const befores = (calls: Call[]) => messageCalls(calls).map((c) => new URL(c.url).searchParams.get('before'))
/** 只在第一页（没有 before）返回这一页，之后返回空页：模拟一个正常翻到头的服务端 */
const pageOnce = (page: unknown) => (_c: Call, url: URL) => (url.searchParams.get('before') === null ? page : [])
/**
 * 按升序的全量消息模拟服务端翻页：before 可开可闭区间（inclusive），页内可升可降序（descending），
 * limit 可被服务端悄悄夹到 cap（真实后端夹到 100）。
 */
function pagedServer(all: Array<{ id: string | number }>, o: { inclusive?: boolean; descending?: boolean; cap?: number } = {}) {
  return (_c: Call, url: URL) => {
    const before = url.searchParams.get('before')
    const limit = Math.min(Number(url.searchParams.get('limit')), o.cap ?? Infinity)
    const pos = before === null ? all.length : all.findIndex((m) => String(m.id) === before)
    if (pos < 0) return []
    const end = before === null ? all.length : pos + (o.inclusive ? 1 : 0)
    const page = all.slice(Math.max(0, end - limit), end)
    return o.descending ? [...page].reverse() : page
  }
}
const six = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map((id, i) => msg(id, 'user', 'u1', `t${i + 1}`, `2026-09-28T00:00:0${i + 1}Z`))

// ---------- 登录 ----------
test('qunicaLogin：POST /auth/login 带 email/password，返回 access_token', async () => {
  const { fetchImpl, calls } = fakeFetch({ 'POST /auth/login': { access_token: 'tok', token_type: 'bearer' } })
  assert.equal(await qunicaLogin(base, 'a@b.c', 'pw', fetchImpl), 'tok')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `${base}/api/v2/auth/login`)
  assert.deepEqual(calls[0].body, { email: 'a@b.c', password: 'pw' })
  assert.equal(calls[0].headers['content-type'], 'application/json')
  assert.equal(calls[0].headers.authorization, undefined)
})

test('qunicaLogin：401 时报中文错误，点名端点和邮箱/密码环境变量', async () => {
  const { fetchImpl } = fakeFetch({
    'POST /auth/login': () => new Response(JSON.stringify({ detail: 'Incorrect email or password' }), { status: 401 }),
  })
  await assert.rejects(qunicaLogin(base, 'a@b.c', 'bad', fetchImpl), (e: unknown) => {
    assert.ok(e instanceof QunicaError)
    assert.equal(e.status, 401)
    assert.match(e.message, /POST \/auth\/login/)
    assert.match(e.message, /401/)
    assert.match(e.message, /QUNICA_EMAIL/)
    assert.match(e.message, /QUNICA_PASSWORD/)
    return true
  })
})

test('qunicaLogin：响应里没有 access_token 时报错', async () => {
  const { fetchImpl } = fakeFetch({ 'POST /auth/login': { token: 'x' } })
  await assert.rejects(qunicaLogin(base, 'a@b.c', 'pw', fetchImpl), /access_token/)
})

// ---------- token 解析优先级 ----------
const cfg = { qunica: { baseUrl: base, tokenEnv: 'MY_QUNICA_TOKEN' } }

test('resolveQunicaToken：环境变量里有 token 就直接用，不发请求', async () => {
  const { fetchImpl, calls } = fakeFetch({})
  const env = { MY_QUNICA_TOKEN: ' tok-env ', [QUNICA_EMAIL_ENV]: 'a@b.c', [QUNICA_PASSWORD_ENV]: 'pw' }
  assert.equal(await resolveQunicaToken(cfg, env, fetchImpl), 'tok-env')
  assert.equal(calls.length, 0)
})

test('resolveQunicaToken：没有 token 但有邮箱密码时登录', async () => {
  const { fetchImpl, calls } = fakeFetch({ 'POST /auth/login': { access_token: 'tok-login' } })
  const env = { MY_QUNICA_TOKEN: '  ', [QUNICA_EMAIL_ENV]: 'a@b.c', [QUNICA_PASSWORD_ENV]: 'pw' }
  assert.equal(await resolveQunicaToken(cfg, env, fetchImpl), 'tok-login')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'POST')
  assert.deepEqual(calls[0].body, { email: 'a@b.c', password: 'pw' })
})

test('resolveQunicaToken：两种凭据都没有时报中文错误，说明两种办法', async () => {
  const { fetchImpl, calls } = fakeFetch({})
  await assert.rejects(resolveQunicaToken(cfg, { [QUNICA_EMAIL_ENV]: 'only-email' }, fetchImpl), (e: unknown) => {
    assert.ok(e instanceof Error)
    assert.match(e.message, /MY_QUNICA_TOKEN/)
    assert.match(e.message, /QUNICA_EMAIL/)
    assert.match(e.message, /QUNICA_PASSWORD/)
    return true
  })
  assert.equal(calls.length, 0)
})

// ---------- 读房间 ----------
test('createQunicaSource：分页 before=、过滤 system/非文本、映射发言人和角色、按时间升序', async () => {
  // 服务端每页升序；第一页是最新的一页
  const newest = [
    msg('m3', 'agent', 'ag-eng', '用唯一键', '2026-09-28T00:00:03Z'),
    msg('m4', 'system', null, '系统提示', '2026-09-28T00:00:04Z'),
    msg('m5', 'agent', 'ag-eng', null, '2026-09-28T00:00:05Z', 'tool_call'),
  ]
  const older = [
    msg('m1', 'user', 'u1', '第一句', '2026-09-28T00:00:01Z'),
    msg('m2', 'agent', 'ag-mod', '请技术说', '2026-09-28T00:00:02Z'),
  ]
  const { fetchImpl, calls } = fakeFetch({
    ...roomRoutes,
    'GET /groups/g1/messages': (_c: Call, url: URL) => {
      const before = url.searchParams.get('before')
      return before === null ? newest : before === 'm3' ? older : []
    },
  })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl, pageSize: 3 }).load()
  assert.equal(t.source, 'qunica')
  assert.equal(t.title, '支付方案')
  assert.deepEqual(
    t.messages.map((m) => [m.speaker, m.role, m.text, m.at]),
    [
      ['张明', 'human', '第一句', '2026-09-28T00:00:01Z'],
      ['主持人', 'moderator', '请技术说', '2026-09-28T00:00:02Z'],
      ['技术视角', 'agent', '用唯一键', '2026-09-28T00:00:03Z'],
    ],
  )
  const pages = messageCalls(calls).map((c) => new URL(c.url))
  assert.equal(pages.length, 3, '一直翻到空页为止，不按"页不满"提前停')
  assert.equal(pages[0].searchParams.get('limit'), '3')
  assert.equal(pages[0].searchParams.get('before'), null)
  assert.equal(pages[1].searchParams.get('before'), 'm3')
  assert.equal(pages[2].searchParams.get('before'), 'm1')
  assert.ok(
    calls.every((c) => c.headers.authorization === 'Bearer t'),
    '每个请求都带 Bearer',
  )
  // 房间、成员、agent 各只取一次
  assert.equal(calls.filter((c) => c.url.endsWith('/groups/g1')).length, 1)
  assert.equal(calls.filter((c) => c.url.endsWith('/groups/g1/members')).length, 1)
  assert.equal(calls.filter((c) => c.url.endsWith('/agents')).length, 1)
})

test('createQunicaSource：整页拿满就继续翻，翻到空页停止', async () => {
  const pageA = [msg('m3', 'user', 'u1', 'c', '2026-09-28T00:00:03Z'), msg('m4', 'user', 'u1', 'd', '2026-09-28T00:00:04Z')]
  const pageB = [msg('m1', 'user', 'u1', 'a', '2026-09-28T00:00:01Z'), msg('m2', 'user', 'u1', 'b', '2026-09-28T00:00:02Z')]
  const { fetchImpl, calls } = fakeFetch({
    ...roomRoutes,
    'GET /groups/g1/messages': (_c: Call, url: URL) => {
      const before = url.searchParams.get('before')
      return before === null ? pageA : before === 'm3' ? pageB : []
    },
  })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl, pageSize: 2 }).load()
  assert.deepEqual(
    t.messages.map((m) => m.text),
    ['a', 'b', 'c', 'd'],
  )
  assert.deepEqual(
    messageCalls(calls).map((c) => new URL(c.url).searchParams.get('before')),
    [null, 'm3', 'm1'],
  )
})

test('createQunicaSource：服务端不理会 before 重复返回同一页 → 报"翻页无进展"而不是悄悄截断，也不死循环', async () => {
  const page = [msg('m1', 'user', 'u1', 'a', '2026-09-28T00:00:01Z'), msg('m2', 'user', 'u1', 'b', '2026-09-28T00:00:02Z')]
  const { fetchImpl, calls } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': page })
  await assert.rejects(createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl, pageSize: 2 }).load(), (e: unknown) => {
    assert.ok(e instanceof QunicaError)
    assert.match(e.message, /GET \/groups\/g1\/messages/)
    assert.match(e.message, /翻页无进展/)
    assert.match(e.message, /before=m1/)
    return true
  })
  assert.equal(messageCalls(calls).length, 2)
})

test('createQunicaSource：since 丢掉更早的消息，并且不再往前翻页', async () => {
  const newest = [msg('m2', 'user', 'u1', '旧', '2026-09-27T00:00:00Z'), msg('m3', 'user', 'u1', '新', '2026-09-28T00:00:00Z')]
  const { fetchImpl, calls } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': newest })
  const t = await createQunicaSource({
    baseUrl: base,
    token: 't',
    groupId: 'g1',
    since: '2026-09-27T12:00:00Z',
    fetchImpl,
    pageSize: 2,
  }).load()
  assert.deepEqual(
    t.messages.map((m) => m.text),
    ['新'],
  )
  assert.equal(messageCalls(calls).length, 1, '最旧一条已早于 since，不该再翻页')
})

test('createQunicaSource：since 与 created_at 按时间比较，不受写法差异影响', async () => {
  const page = [msg('m1', 'user', 'u1', '旧', '2026-09-28T08:00:00+08:00'), msg('m2', 'user', 'u1', '新', '2026-09-28T01:00:00.000Z')]
  const { fetchImpl } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': page })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', since: '2026-09-28T00:30:00Z', fetchImpl }).load()
  assert.deepEqual(
    t.messages.map((m) => m.text),
    ['新'],
  )
})

test('createQunicaSource：空内容、非文本、system 都跳过；空房间返回空列表', async () => {
  const page = [
    msg('m1', 'user', 'u1', '', '2026-09-28T00:00:01Z'),
    msg('m2', 'user', 'u1', '   ', '2026-09-28T00:00:02Z'),
    msg('m3', 'agent', 'ag-eng', { blocks: [] }, '2026-09-28T00:00:03Z'),
    msg('m4', 'agent', 'ag-eng', 'x', '2026-09-28T00:00:04Z', 'image'),
    msg('m5', 'system', null, 'joined', '2026-09-28T00:00:05Z'),
  ]
  const warn = mock.method(console, 'warn', () => {})
  try {
    const { fetchImpl } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': pageOnce(page) })
    const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }).load()
    assert.deepEqual(t.messages, [])
    // content 不是字串（结构化内容）要说出来，不能悄悄当空消息
    const related = warn.mock.calls.filter((c) => /content/.test(String(c.arguments[0])))
    assert.equal(related.length, 1)
    assert.match(String(related[0].arguments[0]), /blocks/)
  } finally {
    warn.mock.restore()
  }
  const empty = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': [] })
  const t2 = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl: empty.fetchImpl }).load()
  assert.deepEqual(t2.messages, [])
  assert.equal(t2.title, '支付方案')
})

test('createQunicaSource：查不到名字时回退到 sender_id，房间没有名字时回退到 groupId', async () => {
  const page = [
    msg('m1', 'user', 'u-stranger', '路人', '2026-09-28T00:00:01Z'),
    msg('m2', 'agent', 'ag-unknown', '陌生 agent', '2026-09-28T00:00:02Z'),
    msg('m3', 'agent', null, '无 id', '2026-09-28T00:00:03Z'),
  ]
  const { fetchImpl } = fakeFetch({
    'GET /groups/g1': { id: 'g1' },
    'GET /groups/g1/members': [],
    'GET /agents': [],
    'GET /groups/g1/messages': pageOnce(page),
  })
  const warn = mock.method(console, 'warn', () => {})
  let t
  try {
    t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }).load()
    // 房间对象没有 name / title 时要提醒，并列出实际字段
    const related = warn.mock.calls.filter((c) => /name/.test(String(c.arguments[0])))
    assert.equal(related.length, 1)
    assert.match(String(related[0].arguments[0]), /顶层字段：id/)
  } finally {
    warn.mock.restore()
  }
  assert.equal(t.title, 'g1')
  assert.deepEqual(
    t.messages.map((m) => [m.speaker, m.role]),
    [
      ['u-stranger', 'human'],
      ['ag-unknown', 'agent'],
      ['agent', 'agent'],
    ],
  )
})

test('createQunicaSource：房间对象用 title 字段时也能取到名字', async () => {
  const { fetchImpl } = fakeFetch({
    ...roomRoutes,
    'GET /groups/g1': { id: 'g1', title: '用 title 的房间' },
    'GET /groups/g1/messages': [],
  })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }).load()
  assert.equal(t.title, '用 title 的房间')
})

test('createQunicaSource：threadId 透传为 thread_id 查询参数', async () => {
  const { fetchImpl, calls } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': [] })
  await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', threadId: 'th-9', fetchImpl }).load()
  const u = new URL(messageCalls(calls)[0].url)
  assert.equal(u.searchParams.get('thread_id'), 'th-9')
  assert.equal(u.searchParams.get('limit'), '100')
})

test('createQunicaSource：agent 角色走 inferRole；user 一律 human', async () => {
  const page = [
    msg('m1', 'agent', 'ag-mod', 'a', '2026-09-28T00:00:01Z'),
    msg('m2', 'agent', 'ag-eng', 'b', '2026-09-28T00:00:02Z'),
    msg('m3', 'agent', 'ag-me', 'c', '2026-09-28T00:00:03Z'),
    msg('m4', 'user', 'u-mod', 'd', '2026-09-28T00:00:04Z'),
  ]
  const { fetchImpl } = fakeFetch({
    ...roomRoutes,
    'GET /agents': [
      { id: 'ag-mod', name: '会议主持' },
      { id: 'ag-eng', name: 'Engineer' },
      { id: 'ag-me', name: 'user' },
    ],
    'GET /groups/g1/members': [{ user_id: 'u-mod', display_name: '主持人张' }],
    'GET /groups/g1/messages': pageOnce(page),
  })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }).load()
  assert.deepEqual(
    t.messages.map((m) => [m.speaker, m.role]),
    [
      ['会议主持', 'moderator'],
      ['Engineer', 'agent'],
      ['user', 'human'],
      ['主持人张', 'human'],
    ],
  )
})

test('createQunicaSource：列表被包在对象里（items/messages 等）也能读', async () => {
  const { fetchImpl } = fakeFetch({
    'GET /groups/g1': { id: 'g1', name: 'r' },
    'GET /groups/g1/members': { items: [{ user_id: 'u1', display_name: '甲' }] },
    'GET /agents': { agents: [{ id: 'ag-1', name: '乙' }] },
    'GET /groups/g1/messages': pageOnce({
      messages: [msg('m1', 'user', 'u1', 'hi', '2026-09-28T00:00:01Z'), msg('m2', 'agent', 'ag-1', 'yo', '2026-09-28T00:00:02Z')],
    }),
  })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }).load()
  assert.deepEqual(
    t.messages.map((m) => m.speaker),
    ['甲', '乙'],
  )
})

test('createQunicaSource：消息缺 message_type 时按文本处理并只警告一次', async () => {
  const warn = mock.method(console, 'warn', () => {})
  try {
    // 注意：显式传 undefined 会触发默认参数，所以这里把字段整个删掉
    const page = [msg('m1', 'user', 'u1', 'a', '2026-09-28T00:00:01Z'), msg('m2', 'user', 'u1', 'b', '2026-09-28T00:00:02Z')].map(
      ({ message_type: _omit, ...rest }) => rest,
    )
    const { fetchImpl } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': pageOnce(page) })
    const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }).load()
    assert.deepEqual(
      t.messages.map((m) => m.text),
      ['a', 'b'],
    )
    const related = warn.mock.calls.filter((c) => /message_type/.test(String(c.arguments[0])))
    assert.equal(related.length, 1)
    assert.match(String(related[0].arguments[0]), /qunica/)
  } finally {
    warn.mock.restore()
  }
})

test('createQunicaSource：baseUrl 末尾斜杠不会拼出双斜杠', async () => {
  const { fetchImpl, calls } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': [] })
  await createQunicaSource({ baseUrl: `${base}/`, token: 't', groupId: 'g1', fetchImpl }).load()
  assert.ok(
    calls.every((c) => c.url.startsWith(`${base}/api/v2/`)),
    calls.map((c) => c.url).join('\n'),
  )
})

// ---------- 错误要点名端点 ----------
test('createQunicaSource：非 2xx 时报中文错误，含方法、端点、状态码和响应摘录', async () => {
  const { fetchImpl } = fakeFetch({
    ...roomRoutes,
    'GET /groups/g1': () => new Response(JSON.stringify({ detail: 'Group not found' }), { status: 404 }),
    'GET /groups/g1/messages': [],
  })
  await assert.rejects(createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }).load(), (e: unknown) => {
    assert.ok(e instanceof QunicaError)
    assert.equal(e.status, 404)
    assert.match(e.message, /GET \/groups\/g1\b/)
    assert.match(e.message, /404/)
    assert.match(e.message, /Group not found/)
    return true
  })
})

test('createQunicaSource：401 时提示 token 环境变量和登录方式', async () => {
  const { fetchImpl } = fakeFetch({
    ...roomRoutes,
    'GET /groups/g1/messages': () => new Response(JSON.stringify({ detail: 'Could not validate credentials' }), { status: 401 }),
  })
  await assert.rejects(
    createQunicaSource({ baseUrl: base, token: 'stale', groupId: 'g1', tokenEnv: 'MY_QUNICA_TOKEN', fetchImpl }).load(),
    (e: unknown) => {
      assert.ok(e instanceof QunicaError)
      assert.equal(e.status, 401)
      assert.match(e.message, /GET \/groups\/g1\/messages/)
      assert.match(e.message, /MY_QUNICA_TOKEN/)
      assert.match(e.message, /QUNICA_EMAIL/)
      return true
    },
  )
})

test('createQunicaSource：连不上时报"无法连接 qunica"并点名端点', async () => {
  const fetchImpl = (async () => {
    throw new TypeError('fetch failed')
  }) as unknown as typeof fetch
  await assert.rejects(createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }).load(), (e: unknown) => {
    assert.ok(e instanceof QunicaError)
    assert.equal(e.status, undefined)
    assert.match(e.message, /无法连接 qunica/)
    assert.match(e.message, /GET \/groups\/g1/)
    assert.match(e.message, /fetch failed/)
    assert.ok(e.cause instanceof TypeError)
    return true
  })
})

test('createQunicaSource：响应不是 JSON 或不是数组时报可读错误', async () => {
  const notJson = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': () => new Response('<html>oops</html>', { status: 200 }) })
  await assert.rejects(
    createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl: notJson.fetchImpl }).load(),
    (e: unknown) => {
      assert.ok(e instanceof QunicaError)
      assert.match(e.message, /GET \/groups\/g1\/messages/)
      assert.match(e.message, /JSON/)
      return true
    },
  )
  const notList = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': { total: 0 } })
  await assert.rejects(
    createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl: notList.fetchImpl }).load(),
    (e: unknown) => {
      assert.ok(e instanceof QunicaError)
      assert.match(e.message, /GET \/groups\/g1\/messages/)
      assert.match(e.message, /total/)
      return true
    },
  )
})

// ---------- 发消息 ----------
test('postGroupMessage：POST /groups/{id}/messages，body 为 {content, attachments: []}', async () => {
  const { fetchImpl, calls } = fakeFetch({ 'POST /groups/g1/messages': { user_message: { id: 'x' } } })
  await postGroupMessage({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }, '摘要')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].url, `${base}/api/v2/groups/g1/messages`)
  assert.deepEqual(calls[0].body, { content: '摘要', attachments: [] })
  assert.equal(calls[0].headers.authorization, 'Bearer t')
  assert.equal(calls[0].headers['content-type'], 'application/json')
})

test('postGroupMessage：给了 threadId 时随 body 带上 thread_id', async () => {
  const { fetchImpl, calls } = fakeFetch({ 'POST /groups/g1/messages': {} })
  await postGroupMessage({ baseUrl: base, token: 't', groupId: 'g1', threadId: 'th-1', fetchImpl }, '摘要')
  assert.deepEqual(calls[0].body, { content: '摘要', attachments: [], thread_id: 'th-1' })
})

test('postGroupMessage：非 2xx 时报中文错误，含状态码和响应摘录', async () => {
  const { fetchImpl } = fakeFetch({ 'POST /groups/g1/messages': () => new Response('内部错误：数据库连接失败', { status: 500 }) })
  await assert.rejects(postGroupMessage({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }, '摘要'), (e: unknown) => {
    assert.ok(e instanceof QunicaError)
    assert.equal(e.status, 500)
    assert.match(e.message, /POST \/groups\/g1\/messages/)
    assert.match(e.message, /500/)
    assert.match(e.message, /数据库连接失败/)
    return true
  })
})

test('postGroupMessage：响应摘录截断过长的 body', async () => {
  const { fetchImpl } = fakeFetch({ 'POST /groups/g1/messages': () => new Response('x'.repeat(2000), { status: 502 }) })
  await assert.rejects(postGroupMessage({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }, '摘要'), (e: unknown) => {
    assert.ok(e instanceof Error)
    assert.ok(e.message.length < 600, `错误信息过长：${e.message.length}`)
    return true
  })
})

// ---------- 翻页：不依赖服务端的页大小、before 的开闭、页内顺序 ----------
test('createQunicaSource：服务端把 limit 夹小（真实后端夹到 100）时仍翻到全部消息', async () => {
  const five = six.slice(0, 5)
  const { fetchImpl, calls } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': pagedServer(five, { cap: 2 }) })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl, pageSize: 5 }).load()
  assert.deepEqual(
    t.messages.map((m) => m.text),
    ['t1', 't2', 't3', 't4', 't5'],
  )
  assert.deepEqual(befores(calls), [null, 'm4', 'm2', 'm1'])
})

test('createQunicaSource：before 是闭区间（把游标那条也返回）时不丢消息、不重复', async () => {
  const { fetchImpl, calls } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': pagedServer(six, { inclusive: true }) })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl, pageSize: 3 }).load()
  assert.deepEqual(
    t.messages.map((m) => m.text),
    ['t1', 't2', 't3', 't4', 't5', 't6'],
  )
  assert.deepEqual(befores(calls), [null, 'm4', 'm2', 'm1'])
})

test('createQunicaSource：页内最新在前时按 created_at 找最旧一条当游标，结果仍按时间升序', async () => {
  const { fetchImpl, calls } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': pagedServer(six, { descending: true }) })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl, pageSize: 2 }).load()
  assert.deepEqual(
    t.messages.map((m) => m.text),
    ['t1', 't2', 't3', 't4', 't5', 't6'],
  )
  assert.deepEqual(befores(calls), [null, 'm5', 'm3', 'm1'])
})

test('createQunicaSource：数字 id 转成字串放进 before=；特殊字符会被 URL 编码', async () => {
  const numeric = [1, 2, 3].map((n) => ({ ...msg(`x${n}`, 'user', 'u1', `t${n}`, `2026-09-28T00:00:0${n}Z`), id: n }))
  const { fetchImpl, calls } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': pagedServer(numeric) })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl, pageSize: 2 }).load()
  assert.deepEqual(
    t.messages.map((m) => m.text),
    ['t1', 't2', 't3'],
  )
  assert.deepEqual(befores(calls), [null, '2', '1'])

  const odd = [msg('a/b&c=d', 'user', 'u1', 'x', '2026-09-28T00:00:01Z'), msg('m2', 'user', 'u1', 'y', '2026-09-28T00:00:02Z')]
  const second = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': pagedServer(odd) })
  await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl: second.fetchImpl, pageSize: 2 }).load()
  assert.ok(messageCalls(second.calls)[1].url.includes('before=a%2Fb%26c%3Dd'), messageCalls(second.calls)[1].url)
})

// ---------- since 的边界 ----------
test('createQunicaSource：created_at 恰好等于 since 的消息保留；没有 created_at 的消息不会被 since 过滤掉', async () => {
  const page = [
    msg('m1', 'user', 'u1', '早', '2026-09-27T00:00:00Z'),
    msg('m2', 'user', 'u1', '恰好', '2026-09-28T00:00:00Z'),
    { ...msg('m3', 'user', 'u1', '没时间', ''), created_at: undefined },
    msg('m4', 'user', 'u1', '晚', '2026-09-28T00:00:01Z'),
  ]
  const { fetchImpl } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': pageOnce(page) })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', since: '2026-09-28T00:00:00Z', fetchImpl }).load()
  assert.deepEqual(
    t.messages.map((m) => m.text),
    ['恰好', '没时间', '晚'],
  )
})

test('createQunicaSource：since 不是合法时间时立刻报中文错误，而不是悄悄比较字串', () => {
  assert.throws(() => createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', since: 'yesterday' }), /since[\s\S]*yesterday/)
  assert.throws(() => createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', since: 'not-a-date' }), /ISO/)
})

// ---------- 字段名对不上要提醒 ----------
test('createQunicaSource：消息缺 sender_type 时按 agent 处理并只警告一次，警告点名字段', async () => {
  const warn = mock.method(console, 'warn', () => {})
  try {
    const page = [msg('m1', 'agent', 'ag-eng', 'a', '2026-09-28T00:00:01Z'), msg('m2', 'agent', 'ag-eng', 'b', '2026-09-28T00:00:02Z')].map(
      ({ sender_type: _omit, ...rest }) => rest,
    )
    const { fetchImpl } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': pageOnce(page) })
    const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }).load()
    assert.deepEqual(
      t.messages.map((m) => [m.speaker, m.role]),
      [
        ['技术视角', 'agent'],
        ['技术视角', 'agent'],
      ],
    )
    const related = warn.mock.calls.filter((c) => /sender_type/.test(String(c.arguments[0])))
    assert.equal(related.length, 1)
  } finally {
    warn.mock.restore()
  }
})

test('createQunicaSource：警告按 source 实例各记一次，不是整个进程只记一次', async () => {
  const warn = mock.method(console, 'warn', () => {})
  try {
    const page = [msg('m1', 'user', 'u1', 'a', '2026-09-28T00:00:01Z')].map(({ message_type: _omit, ...rest }) => rest)
    for (let i = 0; i < 2; i++) {
      const { fetchImpl } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': pageOnce(page) })
      await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }).load()
    }
    assert.equal(warn.mock.calls.filter((c) => /message_type/.test(String(c.arguments[0]))).length, 2)
  } finally {
    warn.mock.restore()
  }
})

// ---------- 响应体读取失败也要点名端点 ----------
const erroringBody = (e: unknown) =>
  new Response(
    new ReadableStream({
      pull(c) {
        c.error(e)
      },
    }),
    { status: 200 },
  )

test('createQunicaSource：读响应体时出错（连接中断）→ 中文 QunicaError，带方法、端点和状态码', async () => {
  const { fetchImpl } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': () => erroringBody(new Error('boom')) })
  await assert.rejects(createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }).load(), (e: unknown) => {
    assert.ok(e instanceof QunicaError)
    assert.equal(e.status, 200)
    assert.match(e.endpoint, /^\/groups\/g1\/messages/)
    assert.match(e.message, /GET \/groups\/g1\/messages/)
    assert.match(e.message, /读取响应失败/)
    assert.match(e.message, /200/)
    assert.match(e.message, /boom/)
    assert.ok(e.cause instanceof Error)
    return true
  })
})

test('createQunicaSource：读响应体超时 → 说明超时毫秒数，不误导说桌面版没启动', async () => {
  const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  const { fetchImpl } = fakeFetch({ ...roomRoutes, 'GET /groups/g1/messages': () => erroringBody(timeout) })
  await assert.rejects(
    createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl, timeoutMs: 1234 }).load(),
    (e: unknown) => {
      assert.ok(e instanceof QunicaError)
      assert.equal(e.status, 200)
      assert.match(e.message, /超过 1234ms/)
      assert.doesNotMatch(e.message, /桌面版/)
      return true
    },
  )
})

test('createQunicaSource：连接前就超时 → 也说明超时毫秒数，且先请求房间信息所以点名的端点是确定的', async () => {
  const fetchImpl = (async () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  }) as unknown as typeof fetch
  await assert.rejects(createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl, timeoutMs: 500 }).load(), (e: unknown) => {
    assert.ok(e instanceof QunicaError)
    assert.equal(e.status, undefined)
    assert.equal(e.endpoint, '/groups/g1')
    assert.match(e.message, /超过 500ms 未响应/)
    return true
  })
})

test('postGroupMessage：读响应体出错 → QunicaError 点名 POST 端点', async () => {
  const { fetchImpl } = fakeFetch({ 'POST /groups/g1/messages': () => erroringBody(new Error('terminated')) })
  await assert.rejects(postGroupMessage({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl }, '摘要'), (e: unknown) => {
    assert.ok(e instanceof QunicaError)
    assert.match(e.message, /POST \/groups\/g1\/messages/)
    assert.match(e.message, /读取响应失败/)
    assert.match(e.message, /terminated/)
    return true
  })
})

// ---------- 有没有凭据：sync --post 据此决定发房间还是只打印 ----------
test('hasQunicaCredentials：token 或 邮箱+密码 任一齐全才算有', () => {
  assert.equal(hasQunicaCredentials(cfg, { MY_QUNICA_TOKEN: 'tok' }), true)
  assert.equal(hasQunicaCredentials(cfg, { [QUNICA_EMAIL_ENV]: 'a@b.c', [QUNICA_PASSWORD_ENV]: 'pw' }), true)
  assert.equal(hasQunicaCredentials(cfg, { MY_QUNICA_TOKEN: '  ', [QUNICA_EMAIL_ENV]: 'a@b.c' }), false)
  assert.equal(hasQunicaCredentials(cfg, {}), false)
})
