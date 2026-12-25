import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError } from '../src/api/client'
import { describeError } from '../src/api/errors'

test('已映射错误码显示中文提示，并保留需要展示的后端详情', () => {
  assert.equal(describeError(new ApiError(401, 'unauthorized', 'Authentication required')), '请先登录')
  assert.equal(describeError(new ApiError(409, 'workspace_dirty', 'Dirty worktree')), '主工作目录有未提交改动，先提交或暂存')
  assert.equal(describeError(new ApiError(502, 'llm_http_error', 'HTTP 503')), '模型端点返回异常：HTTP 503')
  assert.equal(describeError(new ApiError(409, 'merge_conflict', 'src/app.ts 冲突')), '合并有冲突：src/app.ts 冲突')
})

test('未映射错误码回退到后端 message', () => {
  assert.equal(describeError(new ApiError(400, 'new_backend_error', '后端提供的详细原因')), '后端提供的详细原因')
})

test('网络错误提示检查后端运行状态', () => {
  assert.equal(describeError(new ApiError(0, 'network_error', 'Failed to fetch')), '连不上后端，请确认应用在运行')
  assert.equal(describeError(new TypeError('Failed to fetch')), '连不上后端，请确认应用在运行')
})

test('非 ApiError 异常保留原因，未知值使用通用提示', () => {
  assert.equal(describeError(new Error('读取内容失败')), '读取内容失败')
  assert.equal(describeError(new TypeError('fetchData is not a function')), 'fetchData is not a function')
  assert.equal(describeError('操作已完成'), '操作已完成')
  assert.equal(describeError(null), '操作失败，请稍后重试')
})
