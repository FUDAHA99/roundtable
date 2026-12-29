// 验证 Markdown 切块的标题、原文位置、长度与围栏边界。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chunkMarkdown, type Chunk } from '../src/knowledge/index.js'

function assertLines(text: string, chunks: Chunk[]): void {
  const lines = text.split('\n')
  for (const chunk of chunks) {
    assert.equal(lines.slice(chunk.startLine - 1, chunk.endLine).join('\n'), chunk.text)
  }
}

test('三级标题路径正确，浅层标题重置深层路径', () => {
  const text = '# 安装\n总览\n\n## Windows\n步骤\n### 权限\n说明\n## Linux\n命令\n# 使用\n正文'
  const chunks = chunkMarkdown(text, { sourceId: 'guide' })
  assert.deepEqual(
    chunks.map((chunk) => chunk.headingPath),
    [['安装'], ['安装', 'Windows'], ['安装', 'Windows', '权限'], ['安装', 'Linux'], ['使用']],
  )
  assert.deepEqual(
    chunks.map((chunk) => chunk.id),
    ['guide#0', 'guide#1', 'guide#2', 'guide#3', 'guide#4'],
  )
  assert.ok(chunks.every((chunk) => chunk.text.startsWith('#') && chunk.sourceId === 'guide'))
  assertLines(text, chunks)
})

test('连续标题附到后续正文，单独标题不成块，跳级路径不补空标题', () => {
  const text = '# 安装\n\n### Windows\n\n正文\n# 空节'
  const chunks = chunkMarkdown(text, { sourceId: 'guide' })
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].text, '# 安装\n\n### Windows\n\n正文')
  assert.deepEqual(chunks[0].headingPath, ['安装', 'Windows'])
  assertLines(text, chunks)
  assert.deepEqual(chunkMarkdown('# 空节\n## 子节', { sourceId: 'empty' }), [])
})

test('支持六级标题和可选结尾井号，普通井号文本不是标题', () => {
  const text = '###### 深层 ###\n正文\n#普通文本\n####### 也不是标题'
  const chunks = chunkMarkdown(text, { sourceId: 'guide' })
  assert.deepEqual(chunks[0].headingPath, ['深层'])
  assert.equal(chunks[0].text, text)
})

test('同标题段落累加到目标长度后封块，保留内部空行与缩进', () => {
  const text = '\n# 标题\n\n  第一段\n\n第二段\n\n第三段\n\n'
  const chunks = chunkMarkdown(text, { sourceId: 'source', targetChars: 15, maxChars: 30, minChars: 0 })
  assert.equal(chunks.length, 2)
  assert.equal(chunks[0].text, '# 标题\n\n  第一段\n\n第二段')
  assert.equal(chunks[1].text, '第三段')
  assertLines(text, chunks)
})

test('长段按码点硬切，保留字符且每块不超过上限', () => {
  const text = '😀文'.repeat(1100)
  const chunks = chunkMarkdown(text, { sourceId: 'long', targetChars: 60, maxChars: 80, minChars: 0 })
  assert.ok(chunks.length > 1)
  assert.equal(chunks.map((chunk) => chunk.text).join(''), text)
  chunks.forEach((chunk, i) => {
    assert.ok([...chunk.text].length <= 80)
    assert.equal(chunk.startLine, 1)
    assert.equal(chunk.endLine, 1)
    assert.equal(chunk.id, `long#${i}`)
  })
})

test('硬切尽量选句末与换行，行号仍指向原文', () => {
  const sentence = '甲'.repeat(44) + '。' + '乙'.repeat(55)
  const chunks = chunkMarkdown(sentence, { sourceId: 's', targetChars: 60, maxChars: 80, minChars: 0 })
  assert.ok(chunks[0].text.endsWith('。'))
  assert.equal(chunks.map((chunk) => chunk.text).join(''), sentence)
  const text = ['甲'.repeat(44), '乙'.repeat(44), '丙'.repeat(44)].join('\n')
  const lines = chunkMarkdown(text, { sourceId: 's', targetChars: 60, maxChars: 80, minChars: 0 })
  assertLines(text, lines)
  assert.deepEqual(
    lines.map((chunk) => chunk.startLine),
    [1, 2, 3],
  )
})

test('末尾不足最小长度的小块并入前块，允许超过上限', () => {
  const text = '甲'.repeat(80) + '\n\n尾段'
  const chunks = chunkMarkdown(text, { sourceId: 's', targetChars: 60, maxChars: 80, minChars: 40 })
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].text, text)
  assertLines(text, chunks)
})

test('相同标题名的不同小节也不跨标题合并', () => {
  const text = '# 标题\n' + '甲'.repeat(60) + '\n# 标题\n尾段'
  const chunks = chunkMarkdown(text, { sourceId: 's', targetChars: 50, maxChars: 80, minChars: 40 })
  assert.equal(chunks.length, 2)
  assert.equal(chunks[1].text, '# 标题\n尾段')
  assertLines(text, chunks)
})

test('普通代码围栏内空行和标题不切段，即使超过目标长度也保持完整', () => {
  const code = '```ts\nconst value = 1\n\n# 这是代码\nconst next = 2\n```'
  const text = '# 示例\n前言\n\n' + code + '\n\n后记'
  const chunks = chunkMarkdown(text, { sourceId: 's', targetChars: 15, maxChars: 80, minChars: 0 })
  assert.ok(chunks.some((chunk) => chunk.text.includes(code)))
  assert.ok(chunks.every((chunk) => chunk.headingPath.join('/') === '示例'))
  assertLines(text, chunks)
})

test('超长代码围栏允许硬切，未闭合围栏也保留内容', () => {
  const code = '```ts\n' + 'x'.repeat(200) + '\n```'
  const chunks = chunkMarkdown(code, { sourceId: 's', targetChars: 60, maxChars: 80, minChars: 0 })
  assert.ok(chunks.length > 1)
  assert.ok(chunks.every((chunk) => [...chunk.text].length <= 80))
  assert.equal(chunks.map((chunk) => chunk.text).join(''), code)
  const unclosed = '```\n# 不是标题\n\n内容'
  assert.equal(chunkMarkdown(unclosed, { sourceId: 's' })[0].text, unclosed)
})

test('标题附到接近上限的代码围栏时，仍保持围栏完整', () => {
  const text = '# 安装示例\n\n```\n' + 'x'.repeat(72) + '\n```'
  const chunks = chunkMarkdown(text, { sourceId: 's', targetChars: 60, maxChars: 80, minChars: 0 })
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].text, text)
  assertLines(text, chunks)
})

test('更长围栏不会被内部三个反引号关闭', () => {
  const text = '````md\n```\n# 代码标题\n```\n````'
  const chunks = chunkMarkdown(text, { sourceId: 's', targetChars: 10 })
  assert.equal(chunks.length, 1)
  assert.deepEqual(chunks[0].headingPath, [])
  assert.equal(chunks[0].text, text)
})

test('CRLF 与 LF 产生相同文本、行号和 id', () => {
  const text = '# 标题\n\n正文\n\n## 子标题\n```\n代码\n```\n'
  assert.deepEqual(chunkMarkdown(text.replace(/\n/g, '\r\n'), { sourceId: 's' }), chunkMarkdown(text, { sourceId: 's' }))
})

test('无标题纯文本只按空行累加，空文档无块', () => {
  const text = '第一行\n第二行\n\n另一段'
  const chunks = chunkMarkdown(text, { sourceId: 'plain', targetChars: 5, minChars: 0 })
  assert.deepEqual(
    chunks.map((chunk) => chunk.text),
    ['第一行\n第二行', '另一段'],
  )
  assert.ok(chunks.every((chunk) => chunk.headingPath.length === 0))
  assertLines(text, chunks)
  for (const empty of ['', '\n \n\t']) assert.deepEqual(chunkMarkdown(empty, { sourceId: 's' }), [])
})

test('默认使用 600 目标、800 上限、400 最小长度', () => {
  const text = ['甲'.repeat(600), '乙'.repeat(600), '尾'.repeat(399)].join('\n\n')
  const chunks = chunkMarkdown(text, { sourceId: 'defaults' })
  assert.deepEqual(
    chunks.map((chunk) => [...chunk.text].length),
    [600, 1001],
  )
  assertLines(text, chunks)
})

test('无效长度明确拒绝，避免硬切不前进', () => {
  for (const maxChars of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => chunkMarkdown('正文', { sourceId: 's', maxChars }), /长度/)
  }
})
