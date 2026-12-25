import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyDiffLine } from '../src/components/reviewDiff'

test('diff 文件头识别普通路径、空格及中文路径', () => {
  assert.equal(classifyDiffLine('diff --git a/src/app.ts b/src/app.ts'), 'file')
  assert.equal(classifyDiffLine('diff --git a/项目 文件.txt b/项目 文件.txt'), 'file')
  assert.equal(classifyDiffLine(' diff --git a/example b/example'), 'context')
})

test('diff 增删行按首字符分类，普通上下文保持不变', () => {
  assert.equal(classifyDiffLine('+新增内容'), 'addition')
  assert.equal(classifyDiffLine('-删除内容'), 'deletion')
  assert.equal(classifyDiffLine('+++ b/app.ts'), 'addition')
  assert.equal(classifyDiffLine('--- a/app.ts'), 'deletion')
  assert.equal(classifyDiffLine(' +保留的上下文'), 'context')
  assert.equal(classifyDiffLine(''), 'context')
})

test('diff hunk 头独立分类，函数内容里的符号不误判', () => {
  assert.equal(classifyDiffLine('@@ -1,3 +1,4 @@ function app()'), 'hunk')
  assert.equal(classifyDiffLine('@@ -0,0 +1 @@'), 'hunk')
  assert.equal(classifyDiffLine('+@@ 内容'), 'addition')
  assert.equal(classifyDiffLine(' context @@'), 'context')
})
