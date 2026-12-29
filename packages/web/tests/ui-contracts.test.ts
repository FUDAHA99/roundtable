import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { TaskStatusSchema } from '@roundtable/core/contracts'
import { nextTabIndex } from '../src/components/ui/nextTabIndex'
import { taskStatusTone } from '../src/components/ui/statusTone'
import { inferToastTone } from '../src/components/ui/toastTone'
import { ApiError } from '../src/api/client'

const source = fileURLToPath(new URL('../src', import.meta.url))
const tokens = readFileSync(join(source, 'styles/tokens.css'), 'utf8')

test('所有 CSS Module 使用的变量都由 tokens.css 定义', () => {
  const defined = new Set([...tokens.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]))
  function scan(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) scan(path)
      else if (entry.name.endsWith('.module.css')) {
        for (const match of readFileSync(path, 'utf8').matchAll(/var\(\s*(--[\w-]+)/g)) {
          assert.ok(defined.has(match[1]), `${path} 使用未定义变量 ${match[1]}`)
        }
      }
    }
  }
  scan(source)
  for (const match of tokens.matchAll(/var\(\s*(--[\w-]+)/g)) assert.ok(defined.has(match[1]), `令牌引用缺失 ${match[1]}`)
})

test('兼容别名、排版对和布局契约保持完整', () => {
  const required = [
    'color-bg',
    'color-surface',
    'color-text',
    'color-muted',
    'color-border',
    'color-accent',
    'color-on-accent',
    'color-accent-soft',
    'color-danger',
    'color-success',
    'font-sm',
    'font-md',
    'font-lg',
    'font-xl',
    'radius-sm',
    'radius-md',
    'radius-lg',
    'sidebar-width',
    'details-width',
    'page-gutter',
    'panel-padding',
    'z-sticky',
    'z-drawer',
    'z-popover',
    'z-dialog',
    'z-toast',
  ]
  for (let i = 1; i <= 8; i++) required.push(`space-${i}`)
  for (const type of ['caption', 'meta', 'ui', 'body', 'section', 'title', 'display', 'code'])
    required.push(`type-${type}`, `leading-${type}`)
  for (const name of required) assert.match(tokens, new RegExp(`--${name}\\s*:`))
})

test('标签方向键循环，Home / End 跳转，普通键不被接管', () => {
  assert.equal(nextTabIndex(0, 'ArrowRight', 3), 1)
  assert.equal(nextTabIndex(2, 'ArrowRight', 3), 0)
  assert.equal(nextTabIndex(0, 'ArrowLeft', 3), 2)
  assert.equal(nextTabIndex(2, 'ArrowLeft', 3), 1)
  assert.equal(nextTabIndex(1, 'Home', 3), 0)
  assert.equal(nextTabIndex(1, 'End', 3), 2)
  for (const key of ['Tab', 'Enter', 'ArrowUp', 'ArrowDown', 'a']) assert.equal(nextTabIndex(1, key, 3), null)
})

test('空标签与单个标签边界', () => {
  for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) {
    assert.equal(nextTabIndex(0, key, 0), null)
    assert.equal(nextTabIndex(0, key, 1), 0)
  }
})

test('任务语义覆盖 core 的全部状态，未知状态回退 neutral', () => {
  const expected = {
    queued: 'info',
    running: 'info',
    needs_input: 'warning',
    needs_review: 'warning',
    merged: 'success',
    done: 'success',
    failed: 'danger',
    discarded: 'neutral',
    cancelled: 'neutral',
    todo: 'neutral',
  }
  assert.deepEqual([...TaskStatusSchema.options].sort(), Object.keys(expected).sort())
  for (const [status, tone] of Object.entries(expected)) assert.equal(taskStatusTone(status), tone)
  for (const status of ['new_status', '', 'toString']) assert.equal(taskStatusTone(status), 'neutral')
})

test('Toast 普通提示向后兼容，Error 与 ApiError 自动按错误处理', () => {
  assert.equal(inferToastTone('设置已保存'), 'success')
  assert.equal(inferToastTone(new Error('失败')), 'error')
  assert.equal(inferToastTone(new TypeError('Failed to fetch')), 'error')
  assert.equal(inferToastTone(new ApiError(500, 'server_error', '异常')), 'error')
})

test('Toast 显式 tone 优先于自动推断', () => {
  assert.equal(inferToastTone('无法保存', 'error'), 'error')
  assert.equal(inferToastTone('排队中', 'info'), 'info')
  assert.equal(inferToastTone(new Error('已恢复'), 'success'), 'success')
})

test('前端 api/types.ts 从 @roundtable/core/contracts 共享领域类型，不再手抄重复结构', () => {
  const apiTypesSource = readFileSync(join(source, 'api/types.ts'), 'utf8')
  assert.match(apiTypesSource, /from\s+['"]@roundtable\/core\/contracts['"]/)
  for (const forbiddenDuplicate of [
    'export type TaskStatus =',
    'export type Persona = {',
    'export type Room = Omit<',
    'export type Task = TaskDraft & {',
    'export type Workflow = {',
    'export type McpServer = {',
    'export type CompanyUsageReport = {',
  ]) {
    assert.ok(!apiTypesSource.includes(forbiddenDuplicate), `api/types.ts 仍残留重复手抄定义：${forbiddenDuplicate}`)
  }
})
