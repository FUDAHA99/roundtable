import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSummaryPrompt, clampSummary, planFold, splitBudget, summaryAsMessage } from '../src/engine/summary.js'
import type { Message } from '../src/engine/types.js'

const msg = (seq: number, content: string): Message => ({
  id: `m${seq}`,
  roomId: 'r',
  turnId: 't',
  seq,
  senderType: 'persona',
  senderId: 'a',
  senderName: '甲',
  content,
  createdAt: '2026-09-30T00:00:00Z',
})

test('splitBudget：三层约 30/50/20，检索层不低于 600，总量不低于 2000', () => {
  const b = splitBudget(24_000)
  assert.equal(b.history, 12_000)
  assert.equal(b.retrieval, 4_800)
  assert.equal(b.fixed, 24_000 - 12_000 - 4_800)
  assert.equal(b.fixed + b.history + b.retrieval, b.total)
  const small = splitBudget(1000)
  assert.equal(small.total, 2000)
  assert.equal(small.retrieval, 600)
})

test('planFold：不超预算不折；超预算时保留最近 6 条，其余折进摘要；不足 6 条不折', () => {
  const measure = (ms: Message[]) => ms.reduce((n, m) => n + m.content.length, 0)
  const short = Array.from({ length: 5 }, (_, i) => msg(i + 1, 'x'.repeat(100)))
  assert.equal(planFold(short, measure, 10), undefined, '不足 6 条')
  const many = Array.from({ length: 10 }, (_, i) => msg(i + 1, 'x'.repeat(100)))
  assert.equal(planFold(many, measure, 5000), undefined, '预算够')
  const plan = planFold(many, measure, 500)!
  assert.deepEqual(
    plan.fold.map((m) => m.seq),
    [1, 2, 3, 4],
  )
  assert.deepEqual(
    plan.keep.map((m) => m.seq),
    [5, 6, 7, 8, 9, 10],
  )
})

test('摘要提示词含已有提要与新增发言；系统消息形状；超长截断', () => {
  const { system, user } = buildSummaryPrompt({
    previous: '## 已定\n- 甲：用 BM25',
    foldText: '[甲]：先做 BM25\n[乙]：同意',
    roomTitle: '会',
    topic: '检索方案',
  })
  assert.match(system, /## 已定/)
  assert.match(system, /## 未定/)
  assert.match(user, /已有的前情提要\n## 已定\n- 甲：用 BM25/)
  assert.match(user, /新增发言（按时间顺序）\n\[甲\]：先做 BM25/)
  const m = summaryAsMessage({ roomId: 'r', turnId: 't', upToSeq: 4, text: '## 已定\n- x', updatedAt: '2026-09-30T00:00:00Z' })
  assert.equal(m.seq, 0)
  assert.equal(m.senderType, 'system')
  assert.match(m.content, /^【前情提要】（覆盖到第 4 条发言/)
  assert.equal([...clampSummary('字'.repeat(2000))].length, 1001)
  assert.equal(clampSummary('  短  '), '短')
})
