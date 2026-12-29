// 验证排名融合的交集加权、单列表顺序和参数影响。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rrf, type SearchHit } from '../src/knowledge/index.js'

const hits = (...ids: string[]): SearchHit[] => ids.map((id) => ({ id, score: 999 }))

test('两列表交集项排最前，按排名累加分数', () => {
  const result = rrf([hits('a', 'shared'), hits('b', 'shared')])
  assert.deepEqual(
    result.map((hit) => hit.id),
    ['shared', 'a', 'b'],
  )
  assert.equal(result[0].score, 2 / 62)
  assert.equal(result[1].score, 1 / 61)
})

test('只在一个列表出现的项按名次排列，不使用原始分数', () => {
  const list = [
    { id: 'first', score: 1 },
    { id: 'second', score: 100 },
  ]
  assert.deepEqual(
    rrf([list, []]).map((hit) => hit.id),
    ['first', 'second'],
  )
  assert.deepEqual(list, [
    { id: 'first', score: 1 },
    { id: 'second', score: 100 },
  ])
})

test('k 影响分数但不改变单列表顺序', () => {
  const list = hits('a', 'b', 'c')
  const low = rrf([list], 0)
  const high = rrf([list], 100)
  assert.deepEqual(
    low.map((hit) => hit.id),
    high.map((hit) => hit.id),
  )
  assert.equal(low[0].score, 1)
  assert.equal(high[0].score, 1 / 101)
  assert.ok(low.every((hit, i) => hit.score > high[i].score))
})

test('没有列表或命中时返回空数组', () => {
  assert.deepEqual(rrf([]), [])
  assert.deepEqual(rrf([[], []]), [])
})
