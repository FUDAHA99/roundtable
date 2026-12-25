import assert from 'node:assert/strict'
import test from 'node:test'
import { api, ApiError } from '../src/api/client'

test('合并冲突错误保留状态码、错误码、中文说明和冲突文件列表', async (t) => {
  const files = ['src/入口.ts', 'docs/merge notes.md']
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 'merge_conflict', message: '合并存在冲突', files }, { status: 409 }))
  await assert.rejects(api('/api/companies/company-a/tasks/task-a/merge', { method: 'POST' }), (error: unknown) => {
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 409)
    assert.equal(error.code, 'merge_conflict')
    assert.equal(error.message, '合并存在冲突')
    assert.deepEqual(error.files, files)
    return true
  })
})
