import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inferRole } from '../src/source/roles.js'

test('inferRole：我 / user / human / 你 是 human，不区分大小写', () => {
  for (const s of ['我', 'user', 'USER', 'Human', '你', ' 我 ']) assert.equal(inferRole(s), 'human', s)
})

test('inferRole：含"主持"或 moderator 是 moderator', () => {
  for (const s of ['主持人', '会议主持', 'Moderator', 'the moderator']) assert.equal(inferRole(s), 'moderator', s)
})

test('inferRole：其余都是 agent', () => {
  for (const s of ['技术视角', '唱反调的', 'PM', '用户研究']) assert.equal(inferRole(s), 'agent', s)
})
