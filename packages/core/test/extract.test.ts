import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { buildExtractUser, initialIssueState, runExtract } from '../src/extract/extract.js'
import type { LlmClient } from '../src/llm.js'
import type { Transcript } from '../src/types.js'

const transcript: Transcript = {
  source: 'file',
  title: '支付',
  messages: [
    { speaker: '我', role: 'human', text: '要做幂等' },
    { speaker: '技术视角', role: 'agent', text: '用 out_trade_no' },
  ],
}

const llmReply = {
  summary: '讨论了回调幂等',
  decisions: ['按 out_trade_no 幂等'],
  disagreements: [],
  open_questions: ['金额不一致怎么处理'],
  action_items: [
    { title: '实现幂等回调', description: '后端…', rationale: '避免重复入账', suggested_role: 'engineer', priority: 'high' },
    { title: '补集成测试', description: '…', rationale: '…', suggested_role: 'engineer', priority: 'medium' },
  ],
}

function fakeLlm(): LlmClient & { lastUser?: string } {
  const c: LlmClient & { lastUser?: string } = {
    async chatStream() {
      throw new Error('extract 不该调 chatStream')
    },
    async chatJson<T>(schema: z.ZodType<T>, _s: string, user: string) {
      c.lastUser = user
      return schema.parse(llmReply)
    },
    async chatText() {
      return ''
    },
    async ping() {},
  }
  return c
}

test('buildExtractUser 带标题、编号和发言人', () => {
  const u = buildExtractUser(transcript)
  assert.match(u, /支付/)
  assert.match(u, /1\. \[human\] 我：要做幂等/)
  assert.match(u, /2\. \[agent\] 技术视角：用 out_trade_no/)
})

test('runExtract 补齐 id、model、extracted_at', async () => {
  const llm = fakeLlm()
  const e = await runExtract(llm, transcript, 'cc/x', new Date('2026-09-28T01:02:03Z'))
  assert.deepEqual(
    e.action_items.map((a) => a.id),
    ['a1', 'a2'],
  )
  assert.equal(e.model, 'cc/x')
  assert.equal(e.extracted_at, '2026-09-28T01:02:03.000Z')
  assert.match(llm.lastUser ?? '', /out_trade_no/)
})

test('initialIssueState 全部 proposed 并解析指派', async () => {
  const e = await runExtract(fakeLlm(), transcript, 'm')
  const s = initialIssueState(e, (role) => (role === 'engineer' ? 'codex-dev' : 'pm'))
  assert.equal(s.items.length, 2)
  assert.equal(s.items[0].status, 'proposed')
  assert.equal(s.items[0].assignee, 'codex-dev')
  assert.equal(s.items[0].title, '实现幂等回调')
})

function captureWarn<T>(fn: () => Promise<T>): Promise<{ result: T; warnings: string[] }> {
  const warnings: string[] = []
  const orig = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  }
  return fn()
    .then((result) => ({ result, warnings }))
    .finally(() => {
      console.warn = orig
    })
}

test('runExtract 提示词超过 60000 字符时警告并给出实际长度', async () => {
  const long: Transcript = { ...transcript, messages: [{ speaker: '我', role: 'human', text: 'a'.repeat(61_000) }] }
  const { warnings } = await captureWarn(() => runExtract(fakeLlm(), long, 'm'))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /转录很长/)
  assert.match(warnings[0], /--since/)
  const n = Number(warnings[0].match(/（(\d+) 字符）/)?.[1])
  assert.equal(n, buildExtractUser(long).length)
})

test('runExtract 提示词不长时不警告', async () => {
  const { warnings } = await captureWarn(() => runExtract(fakeLlm(), transcript, 'm'))
  assert.deepEqual(warnings, [])
})
