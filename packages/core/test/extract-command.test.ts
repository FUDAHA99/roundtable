import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { extractCommand } from '../src/commands/extract.js'
import type { Config } from '../src/config.js'
import type { LlmClient } from '../src/llm.js'
import { EXTRACT_FILE, ISSUES_FILE, META_FILE, TRANSCRIPT_FILE, readIssueState, readMeta, updateIssueState } from '../src/store.js'
import { ExtractSchema } from '../src/types.js'

const dirs: string[] = []
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'rt-'))
  dirs.push(d)
  return d
}
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

async function config(): Promise<Config> {
  return {
    llm: { baseUrl: 'http://llm.test/v1', model: 'm', apiKeyEnv: 'K' },
    qunica: { baseUrl: 'http://127.0.0.1:8765', tokenEnv: 'MY_QUNICA_TOKEN' },
    multica: { bin: 'multica', roleToAgent: { engineer: 'codex-dev' }, defaultAgent: 'pm' },
    sessionsDir: await tmp(),
  }
}

const llmReply = {
  summary: '讨论了回调幂等',
  decisions: ['按 out_trade_no 幂等'],
  disagreements: [],
  open_questions: ['金额不一致怎么处理'],
  action_items: [
    { title: '实现幂等回调', description: '后端…', rationale: '避免重复入账', suggested_role: 'engineer', priority: 'high' },
    { title: '补集成测试', description: '…', rationale: '…', suggested_role: 'qa', priority: 'medium' },
  ],
}

function fakeLlm() {
  const calls = { ping: 0, json: 0, lastUser: '' }
  const llm: LlmClient = {
    async chatStream() {
      throw new Error('extract 不该调 chatStream')
    },
    async chatJson<T>(schema: z.ZodType<T>, _s: string, user: string) {
      calls.json++
      calls.lastUser = user
      return schema.parse(llmReply)
    },
    async chatText() {
      return ''
    },
    async ping() {
      calls.ping++
    },
  }
  return { llm, calls }
}

// ---------- 假 fetch：按 "METHOD /path" 路由（与 qunica-source.test.ts 的同构；测试文件之间不互相 import） ----------
type Call = { url: string; method: string; headers: Record<string, string>; body?: unknown }
function fakeFetch(routes: Record<string, unknown | ((call: Call, url: URL) => unknown)>) {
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
    const out = typeof v === 'function' ? (v as (c: Call, u: URL) => unknown)(call, url) : v
    if (out instanceof Response) return out
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

function msg(id: string, sender_type: string, sender_id: string, content: string, at: string) {
  return { id, group_id: 'g1', thread_id: 'th-9', sender_type, sender_id, message_type: 'text', content, created_at: at }
}
const room = {
  'GET /groups/g1': { id: 'g1', name: '支付方案' },
  'GET /groups/g1/members': [{ user_id: 'u1', display_name: '张明' }],
  'GET /agents': [{ id: 'ag-eng', name: '技术视角' }],
  'GET /groups/g1/messages': (_c: Call, url: URL) =>
    url.searchParams.get('before') === null
      ? [
          msg('m1', 'user', 'u1', '要做幂等', '2026-09-28T00:00:01Z'),
          msg('m2', 'agent', 'ag-eng', '用 out_trade_no', '2026-09-28T00:00:02Z'),
        ]
      : [],
}

function printed() {
  const lines: string[] = []
  return {
    lines,
    print: (l: string) => {
      lines.push(l)
    },
  }
}

const escapeRe = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')

test('extract --qunica：拉房间、写四个文件，meta.json 记 groupId + threadId，transcript.md 以房间名为标题', async () => {
  const cfg = await config()
  const { llm, calls: llmCalls } = fakeLlm()
  const { fetchImpl, calls } = fakeFetch(room)
  const out = printed()
  const env = { MY_QUNICA_TOKEN: 'tok-env' }

  const dir = await extractCommand(
    { qunica: 'g1', thread: 'th-9', since: '2026-09-28T00:00:00Z' },
    { config: cfg, llm, fetchImpl, env, print: out.print },
  )

  assert.equal(join(cfg.sessionsDir, basename(dir)), dir, '会话目录在 sessionsDir 下')
  assert.match(basename(dir), /^\d{4}-\d{2}-\d{2}-支付方案$/)
  assert.deepEqual((await readdir(dir)).sort(), [EXTRACT_FILE, ISSUES_FILE, META_FILE, TRANSCRIPT_FILE])

  assert.deepEqual(await readMeta(dir), { groupId: 'g1', threadId: 'th-9' })
  const md = await readFile(join(dir, TRANSCRIPT_FILE), 'utf8')
  assert.ok(md.startsWith('# 支付方案\n'), md)
  assert.match(md, /## 张明\n要做幂等/)
  assert.match(md, /## 技术视角\n用 out_trade_no/)

  const extract = ExtractSchema.parse(JSON.parse(await readFile(join(dir, EXTRACT_FILE), 'utf8')))
  assert.deepEqual(
    extract.action_items.map((a) => a.id),
    ['a1', 'a2'],
  )
  assert.equal(extract.model, 'm')
  const state = await readIssueState(dir)
  assert.deepEqual(state.items, [
    { id: 'a1', title: '实现幂等回调', status: 'proposed', assignee: 'codex-dev' },
    { id: 'a2', title: '补集成测试', status: 'proposed', assignee: 'pm' },
  ])

  // token 直接取自环境变量，不登录；thread 透传给来源
  assert.ok(calls.every((c) => c.headers.authorization === 'Bearer tok-env'))
  assert.ok(!calls.some((c) => c.url.includes('/auth/login')))
  const page = calls.find((c) => c.url.includes('/messages'))!
  assert.equal(new URL(page.url).searchParams.get('thread_id'), 'th-9')
  assert.equal(llmCalls.ping, 1)
  assert.match(llmCalls.lastUser, /讨论标题：支付方案/)

  const text = out.lines.join('\n')
  assert.match(text, new RegExp(`会话目录：${escapeRe(dir)}`))
  assert.match(text, /\[a1\] high {3}实现幂等回调 {2}→ codex-dev/)
  assert.ok(text.includes(`npm run bridge -- handoff "${dir}"`), text)
})

test('extract --qunica：没有 token 也没有邮箱密码时报中文错误点名两种办法，不建会话目录，不调模型', async () => {
  const cfg = await config()
  const { llm, calls: llmCalls } = fakeLlm()
  const { fetchImpl, calls } = fakeFetch(room)
  await assert.rejects(extractCommand({ qunica: 'g1' }, { config: cfg, llm, fetchImpl, env: {}, print: () => {} }), (e: Error) => {
    assert.match(e.message, /没有 qunica 凭据/)
    assert.match(e.message, /MY_QUNICA_TOKEN/)
    assert.match(e.message, /QUNICA_EMAIL/)
    return true
  })
  assert.deepEqual(await readdir(cfg.sessionsDir), [])
  assert.equal(calls.length, 0)
  assert.equal(llmCalls.ping, 0)
})

test('extract --qunica：没有 token 但有邮箱密码时先登录再拉房间；没给 --thread 时 meta.json 只有 groupId', async () => {
  const cfg = await config()
  const { llm } = fakeLlm()
  const { fetchImpl, calls } = fakeFetch({ ...room, 'POST /auth/login': { access_token: 'tok-login' } })
  const env = { QUNICA_EMAIL: 'a@b.c', QUNICA_PASSWORD: 'pw' }
  const dir = await extractCommand({ qunica: 'g1' }, { config: cfg, llm, fetchImpl, env, print: () => {} })
  assert.equal(calls[0].method, 'POST')
  assert.match(calls[0].url, /\/auth\/login$/)
  assert.ok(calls.slice(1).every((c) => c.headers.authorization === 'Bearer tok-login'))
  assert.deepEqual(await readMeta(dir), { groupId: 'g1' })
  assert.equal(await readFile(join(dir, META_FILE), 'utf8'), '{\n  "groupId": "g1"\n}')
})

test('extract --file：meta.json 是 {}，标题来自文件', async () => {
  const cfg = await config()
  const { llm } = fakeLlm()
  const src = join(await tmp(), 'talk.md')
  await writeFile(src, '# 支付讨论\n\n## 我\n要做幂等\n\n## 技术视角\n用 out_trade_no\n', 'utf8')
  const dir = await extractCommand({ file: src }, { config: cfg, llm, print: () => {} })
  assert.match(basename(dir), /-支付讨论$/)
  assert.equal(await readFile(join(dir, META_FILE), 'utf8'), '{}')
  assert.deepEqual(await readMeta(dir), {})
  assert.ok((await readFile(join(dir, TRANSCRIPT_FILE), 'utf8')).startsWith('# 支付讨论\n'))
})

test('extract：既没有 --file 也没有 --qunica 时报中文用法错误', async () => {
  const cfg = await config()
  await assert.rejects(
    extractCommand({}, { config: cfg, llm: fakeLlm().llm, print: () => {} }),
    /请指定 --file <路径> 或 --qunica <groupId>/,
  )
})

test('extract：讨论记录为空时报错，不建会话目录', async () => {
  const cfg = await config()
  const { fetchImpl } = fakeFetch({ ...room, 'GET /groups/g1/messages': [] })
  await assert.rejects(
    extractCommand({ qunica: 'g1' }, { config: cfg, llm: fakeLlm().llm, fetchImpl, env: { MY_QUNICA_TOKEN: 't' }, print: () => {} }),
    /讨论记录为空/,
  )
  assert.deepEqual(await readdir(cfg.sessionsDir), [])
})

test('extract 同一天同标题再次运行：写到 -2 目录并提示，已交接会话的 issues.json（含 multica id）原样保留', async () => {
  const cfg = await config()
  const { llm } = fakeLlm()
  const { fetchImpl } = fakeFetch(room)
  const env = { MY_QUNICA_TOKEN: 'tok-env' }
  const dir1 = await extractCommand({ qunica: 'g1' }, { config: cfg, llm, fetchImpl, env, print: () => {} })
  await updateIssueState(dir1, (s) => ({
    ...s,
    items: s.items.map((i) =>
      i.id === 'a1'
        ? { ...i, status: 'created' as const, multica: { issueId: 'id-1', key: 'STW-1' }, createdAt: '2026-09-28T00:00:00Z' }
        : i,
    ),
  }))
  const out = printed()
  const dir2 = await extractCommand({ qunica: 'g1' }, { config: cfg, llm, fetchImpl, env, print: out.print })
  assert.notEqual(dir2, dir1)
  assert.equal(basename(dir2), `${basename(dir1)}-2`)
  const kept = await readIssueState(dir1)
  assert.equal(kept.items[0].status, 'created')
  assert.deepEqual(kept.items[0].multica, { issueId: 'id-1', key: 'STW-1' })
  assert.ok((await readIssueState(dir2)).items.every((i) => i.status === 'proposed'))
  assert.deepEqual((await readdir(dir2)).sort(), [EXTRACT_FILE, ISSUES_FILE, META_FILE, TRANSCRIPT_FILE])
  const text = out.lines.join('\n')
  assert.match(text, /同名会话目录已存在，本次写到：/)
  assert.ok(text.includes(`会话目录：${dir2}`), text)
  assert.ok(text.includes(`npm run bridge -- handoff "${dir2}"`), text)
})

test('extract --qunica：--since 不合法时在登录和调模型之前就报错，不发请求，不建目录', async () => {
  const cfg = await config()
  const { llm, calls: llmCalls } = fakeLlm()
  const { fetchImpl, calls } = fakeFetch({ ...room, 'POST /auth/login': { access_token: 'tok-login' } })
  await assert.rejects(
    extractCommand(
      { qunica: 'g1', since: 'yesterday' },
      { config: cfg, llm, fetchImpl, env: { QUNICA_EMAIL: 'a@b.c', QUNICA_PASSWORD: 'pw' }, print: () => {} },
    ),
    /since 不是合法的 ISO 8601 时间：yesterday/,
  )
  assert.equal(calls.length, 0, '参数错误不该先花一次登录请求')
  assert.equal(llmCalls.ping, 0)
  assert.deepEqual(await readdir(cfg.sessionsDir), [])
})

test('extract：用法错误在读配置之前报出，不依赖配置文件是否存在', async () => {
  const missing = join(await tmp(), 'no-such-config.json')
  await assert.rejects(
    extractCommand({ config: missing }, { llm: fakeLlm().llm, print: () => {} }),
    /请指定 --file <路径> 或 --qunica <groupId>/,
  )
})
