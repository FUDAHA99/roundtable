import assert from 'node:assert/strict'
import test from 'node:test'
import type { Persona } from '../src/api/types'
import { applyMentionPick, filterMentionPersonas, findActiveMention } from '../src/lib/mentionInput'

const PERSONAS: Persona[] = [
  {
    id: 'p1',
    name: '老周',
    title: '系统架构师',
    department: 'engineering',
    responsibilities: [],
    concerns: [],
    style: '',
    authority: 'decide',
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
  },
  {
    id: 'p2',
    name: '林工',
    title: '产品经理',
    department: 'product',
    responsibilities: [],
    concerns: [],
    style: '',
    authority: 'advise',
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
  },
]

test('findActiveMention：识别光标前的 @ 查询词并忽略邮箱', () => {
  assert.deepEqual(findActiveMention('@', 1), { start: 0, end: 1, query: '' })
  assert.deepEqual(findActiveMention('请教 @老', 5), { start: 3, end: 5, query: '老' })
  assert.equal(findActiveMention('hi@example.com', 14), null)
  assert.equal(findActiveMention('@老周 你好', 6), null)
})

test('filterMentionPersonas & applyMentionPick：按称呼或职位过滤并替换补全文本', () => {
  assert.equal(filterMentionPersonas(PERSONAS, '架构').length, 1)
  assert.equal(filterMentionPersonas(PERSONAS, '架构')[0]!.id, 'p1')

  const picked = applyMentionPick('请问 @老 怎么看', { start: 3, end: 5 }, '老周')
  assert.equal(picked.nextText, '请问 @老周 怎么看')
  assert.equal(picked.nextCaret, 7)
})
