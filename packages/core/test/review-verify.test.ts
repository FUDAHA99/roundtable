import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Task } from '../src/executor/types.js'
import { ReviewError } from '../src/review/review.js'
import { buildVerifyFixInstruction, verifyTaskWorktree } from '../src/review/verify.js'

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-v1',
    roomId: 'room-1',
    title: '实现计费校验',
    description: '',
    executor: 'claude',
    policy: 'sandbox',
    status: 'needs_review',
    inPlace: false,
    runs: ['run-1'],
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
    ...overrides,
  }
}

test('verifyTaskWorktree：通过与失败退出码、环境变量净化、输出截断及超时杀进程树', async () => {
  const worktree = await mkdtemp(join(tmpdir(), 'rt-verify-wt-'))
  try {
    await writeFile(
      join(worktree, 'check.mjs'),
      'if (process.env.CLAUDECODE) { console.error("leaked"); process.exit(2); }\nconsole.log("CI=" + process.env.CI + " PASS");\n',
      'utf8',
    )
    const task = makeTask({ worktreePath: worktree })

    const pass = await verifyTaskWorktree(task, 'node check.mjs', {
      env: { ...process.env, CLAUDECODE: '1' },
    })
    assert.equal(pass.ok, true)
    assert.equal(pass.exitCode, 0)
    assert.equal(pass.timedOut, false)
    assert.match(pass.output, /CI=true PASS/)

    await writeFile(
      join(worktree, 'fail.mjs'),
      'console.error("AssertionError: expected 200 to equal 201"); process.exit(1);\n',
      'utf8',
    )
    const fail = await verifyTaskWorktree(task, 'node fail.mjs')
    assert.equal(fail.ok, false)
    assert.equal(fail.exitCode, 1)
    assert.match(fail.output, /AssertionError/)

    const fixPrompt = buildVerifyFixInstruction(fail)
    assert.match(fixPrompt, /node fail\.mjs/)
    assert.match(fixPrompt, /退出码 1/)
    assert.match(fixPrompt, /AssertionError/)

    await writeFile(
      join(worktree, 'flood.mjs'),
      'console.log("X".repeat(5000));\n',
      'utf8',
    )
    const truncated = await verifyTaskWorktree(task, 'node flood.mjs', { maxOutputChars: 500 })
    assert.equal(truncated.ok, true)
    assert.equal(truncated.truncated, true)
    assert.ok(truncated.output.length <= 500)

    await writeFile(
      join(worktree, 'hang.mjs'),
      'setInterval(() => {}, 1000);\n',
      'utf8',
    )
    const hang = await verifyTaskWorktree(task, 'node hang.mjs', { timeoutMs: 1000 })
    assert.equal(hang.ok, false)
    assert.equal(hang.timedOut, true)

    await assert.rejects(
      () => verifyTaskWorktree(makeTask({ inPlace: true }), 'node check.mjs'),
      (err: unknown) => err instanceof ReviewError && err.code === 'in_place',
    )
  } finally {
    await rm(worktree, { recursive: true, force: true })
  }
})
