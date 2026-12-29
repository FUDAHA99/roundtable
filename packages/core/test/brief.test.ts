import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildTaskPrompt } from '../src/executor/brief.js'
import type { Room } from '../src/engine/types.js'
import type { Task } from '../src/executor/types.js'

const at = '2026-09-30T08:00:00.000Z'
const room: Room = {
  id: 'r1',
  title: '支付方案',
  topic: '回调怎么做幂等',
  personaIds: [],
  mode: 'round_robin',
  budget: { maxSteps: 24, maxStepsPerPersona: 6, rounds: 1, contextChars: 24_000 },
  status: 'ended',
  createdAt: at,
  updatedAt: at,
}
const task: Task = {
  id: 't1',
  roomId: 'r1',
  title: '实现幂等回调',
  description: '以 out_trade_no 为唯一键',
  acceptance: '重复回调不重复处理',
  executor: 'codex',
  policy: 'sandbox',
  status: 'queued',
  inPlace: false,
  runs: [],
  createdAt: at,
  updatedAt: at,
}

test('buildTaskPrompt：标题、说明、验收、讨论背景、公司档案、约束按顺序出现；不含 commit 指令', () => {
  const p = buildTaskPrompt({ task, room, company: '圆桌科技：一人公司', decisions: ['用唯一约束'], openQuestions: ['错误码返回什么'] })
  const idx = (s: string) => p.indexOf(s)
  assert.ok(idx('# 任务：实现幂等回调') < idx('## 要做什么'))
  assert.ok(idx('## 要做什么') < idx('## 验收标准'))
  assert.ok(idx('## 验收标准') < idx('## 讨论背景'))
  assert.match(p, /议题：回调怎么做幂等/)
  assert.match(p, /- 用唯一约束/)
  assert.match(p, /- 错误码返回什么/)
  assert.ok(idx('## 讨论背景') < idx('## 公司档案'))
  assert.ok(idx('## 公司档案') < idx('## 约束'))
  assert.match(p, /不要执行 git commit/)
  assert.match(p, /独立的 git worktree/)
  assert.doesNotMatch(p, /追加指令/)
})

test('buildTaskPrompt：续跑时追加指令在最前；原地执行有额外警告；空说明有占位；公司档案截断', () => {
  const p = buildTaskPrompt({
    task: { ...task, description: '   ', acceptance: undefined },
    room,
    instruction: '再加单元测试',
    inPlace: true,
    company: '很长'.repeat(2000),
  })
  assert.match(p, /^# 追加指令\n再加单元测试/)
  assert.match(p, /（没有更多说明，按标题理解）/)
  assert.doesNotMatch(p, /## 验收标准/)
  assert.match(p, /没有版本控制隔离/)
  assert.ok(p.length < 2500, '公司档案被截断')
  assert.match(p, /…/)
})
