import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asList } from '../src/multica/types.js'

function captureWarn<T>(fn: () => T): { result: T; warnings: string[] } {
  const warnings: string[] = []
  const orig = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  }
  try {
    return { result: fn(), warnings }
  } finally {
    console.warn = orig
  }
}

test('asList 直接返回数组，或取出第一个命中的键', () => {
  const { result, warnings } = captureWarn(() => [
    asList<number>([1, 2]),
    asList<number>({ items: [3] }, 'items', 'comments'),
    asList<number>({ comments: [4] }, 'items', 'comments'),
  ])
  assert.deepEqual(result, [[1, 2], [3], [4]])
  assert.deepEqual(warnings, [])
})

test('asList 对象里没有任何请求的键 → 警告一次并列出顶层字段，返回 []', () => {
  const { result, warnings } = captureWarn(() => asList<number>({ data: [1], total: 1 }, 'items', 'comments'))
  assert.deepEqual(result, [])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /data/)
  assert.match(warnings[0], /total/)
  assert.match(warnings[0], /items/)
})

test('asList 对 null / 字符串不警告，返回 []', () => {
  const { result, warnings } = captureWarn(() => [asList(null, 'items'), asList('x', 'items'), asList(undefined, 'items')])
  assert.deepEqual(result, [[], [], []])
  assert.deepEqual(warnings, [])
})
