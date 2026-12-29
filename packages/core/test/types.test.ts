import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ExtractLlmSchema, IssueStateSchema, TranscriptSchema } from '../src/types.js'

test('ExtractLlmSchema 拒绝缺标题的行动项', () => {
  const r = ExtractLlmSchema.safeParse({
    summary: 's',
    decisions: [],
    disagreements: [],
    open_questions: [],
    action_items: [{ description: 'd', rationale: 'r', suggested_role: 'engineer', priority: 'high' }],
  })
  assert.equal(r.success, false)
})

test('ExtractLlmSchema 接受合法输入且不要求 id', () => {
  const r = ExtractLlmSchema.safeParse({
    summary: 's',
    decisions: ['a'],
    disagreements: [],
    open_questions: [],
    action_items: [{ title: 't', description: 'd', rationale: 'r', suggested_role: 'engineer', priority: 'low' }],
  })
  assert.equal(r.success, true)
})

test('IssueStateSchema 往返', () => {
  const state = { items: [{ id: 'a1', title: 't', status: 'proposed' as const }] }
  assert.deepEqual(IssueStateSchema.parse(JSON.parse(JSON.stringify(state))), state)
})

test('TranscriptSchema 限制 role 取值', () => {
  const r = TranscriptSchema.safeParse({ source: 'file', title: 't', messages: [{ speaker: 'x', role: 'bot', text: 'y' }] })
  assert.equal(r.success, false)
})
