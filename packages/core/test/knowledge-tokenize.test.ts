// 验证中英文检索词边界、大小写与词频保留。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tokenize } from '../src/knowledge/index.js'

test('连续中文生成相邻二元组', () => {
  assert.deepEqual(tokenize('登录接口超时'), ['登录', '录接', '接口', '口超', '超时'])
})

test('中英文混排保留段落顺序', () => {
  assert.deepEqual(tokenize('使用 React19 做前端'), ['使用', 'react19', '做前', '前端'])
})

test('单字中文保留，单字拉丁词丢弃', () => {
  assert.deepEqual(tokenize('a 中'), ['中'])
  assert.deepEqual(tokenize('I é 7 19'), ['7', '19'])
})

test('全角与英文标点、连续空白都分隔词', () => {
  assert.deepEqual(tokenize('登录，超时。React/Vue-test：API！\n\t  文档'), ['登录', '超时', 'react', 'vue', 'test', 'api', '文档'])
})

test('空串、纯空白与标点没有检索词', () => {
  for (const text of ['', ' \n\t ', '，。!?']) assert.deepEqual(tokenize(text), [])
})

test('大小写归一且不去重', () => {
  assert.deepEqual(tokenize('REACT React react CAFÉ'), ['react', 'react', 'react', 'café'])
  assert.deepEqual(tokenize('登录 登录'), ['登录', '登录'])
})

test('覆盖 CJK 基本区、扩展 A 和兼容区的边界', () => {
  assert.deepEqual(tokenize('一鿿㐀䶿豈﫿'), ['一鿿', '鿿㐀', '㐀䶿', '䶿豈', '豈﫿'])
})
