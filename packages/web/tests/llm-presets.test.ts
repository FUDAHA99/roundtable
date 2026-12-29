import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError } from '../src/api/client'
import { describeError } from '../src/api/errors'
import { applyLlmPreset, findLlmPreset, llmPresets } from '../src/llm-presets'

test('预置三家国产模型，不包含 9router', () => {
  assert.deepEqual(
    llmPresets.map((preset) => preset.id),
    ['deepseek', 'qwen', 'zhipu'],
  )
  assert.equal(llmPresets[0].baseUrl, 'https://api.deepseek.com')
  assert.equal(llmPresets[0].defaultModel, 'deepseek-flash')
  assert.deepEqual(llmPresets[0].models, ['deepseek-flash', 'deepseek-v4-pro'])
  assert.equal(llmPresets[1].baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1')
  assert.equal(llmPresets[1].defaultModel, 'qwen3.8-max')
  assert.equal(llmPresets[2].baseUrl, 'https://open.bigmodel.cn/api/paas/v4')
  assert.deepEqual(llmPresets[2].models, [])
  assert.equal(llmPresets[2].defaultModel, '')
  assert.equal(
    llmPresets.some((preset) => preset.baseUrl.includes('20128')),
    false,
  )
})

test('套用预置只改端点和模型，并保留密钥标记', () => {
  const next = applyLlmPreset(
    { baseUrl: 'http://localhost:20128/v1', defaultModel: 'old', models: ['old'], apiKeySet: true },
    llmPresets[0],
  )
  assert.equal(next.baseUrl, 'https://api.deepseek.com')
  assert.deepEqual(next.models, ['deepseek-flash', 'deepseek-v4-pro'])
  assert.equal(next.defaultModel, 'deepseek-flash')
  assert.equal(next.apiKeySet, true)
  next.models.push('mutated')
  assert.deepEqual(llmPresets[0].models, ['deepseek-flash', 'deepseek-v4-pro'])
})

test('findLlmPreset 兼容首尾空格与末尾斜杠，自定义地址返回 undefined', () => {
  assert.equal(findLlmPreset(' https://api.deepseek.com/ ')?.id, 'deepseek')
  assert.equal(findLlmPreset('https://dashscope.aliyuncs.com/compatible-mode/v1///')?.id, 'qwen')
  assert.equal(findLlmPreset('http://localhost:11434/v1'), undefined)
  assert.equal(findLlmPreset(''), undefined)
})

test('describeError 映射发现模型的空地址与非法地址错误码', () => {
  assert.equal(describeError(new ApiError(400, 'llm_base_url_required', 'raw')), '请先选择一家模型或填写端点地址')
  assert.equal(
    describeError(new ApiError(400, 'llm_invalid_url', 'raw')),
    '端点地址格式不正确，请填写以 http:// 或 https:// 开头的完整地址',
  )
})
