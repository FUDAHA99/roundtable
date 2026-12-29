import { fileURLToPath } from 'node:url'
const FIXTURE = fileURLToPath(new URL('./fixtures/sample-transcript.md', import.meta.url))
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFileSource, parseJsonlTranscript, parseMarkdownTranscript, renderTranscriptMarkdown } from '../src/source/file.js'

const dirs: string[] = []
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'rt-'))
  dirs.push(d)
  return d
}
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

test('parseMarkdownTranscript 解析标题、发言人和角色', async () => {
  const md = await readFile(FIXTURE, 'utf8')
  const t = parseMarkdownTranscript(md)
  assert.equal(t.title, 'STW 支付方案讨论')
  assert.equal(t.messages.length, 5)
  assert.deepEqual(
    t.messages.map((m) => m.role),
    ['human', 'moderator', 'agent', 'agent', 'moderator'],
  )
  assert.equal(t.messages[2].speaker, '技术视角')
  assert.match(t.messages[2].text, /out_trade_no/)
})

test('parseMarkdownTranscript 没有标题时用默认', () => {
  const t = parseMarkdownTranscript('## A\n你好')
  assert.equal(t.title, '未命名讨论')
  assert.equal(t.messages[0].text, '你好')
})

test('parseJsonlTranscript 首行可为标题', () => {
  const t = parseJsonlTranscript(
    '{"title":"T"}\n{"speaker":"A","role":"agent","text":"x"}\n\n{"speaker":"我","role":"human","text":"y","at":"2026-09-28T00:00:00Z"}',
  )
  assert.equal(t.title, 'T')
  assert.equal(t.messages.length, 2)
  assert.equal(t.messages[1].at, '2026-09-28T00:00:00Z')
})

test('renderTranscriptMarkdown 与 parse 互逆', async () => {
  const md = await readFile(FIXTURE, 'utf8')
  const t = parseMarkdownTranscript(md)
  const again = parseMarkdownTranscript(renderTranscriptMarkdown(t))
  assert.deepEqual(again, t)
})

test('createFileSource 按扩展名选解析器', async () => {
  const t = await createFileSource(FIXTURE).load()
  assert.equal(t.source, 'file')
  assert.equal(t.messages.length, 5)
})

test('parseMarkdownTranscript 去掉开头的 UTF-8 BOM', () => {
  const t = parseMarkdownTranscript('\uFEFF# 带 BOM 的标题\n\n## A\n你好')
  assert.equal(t.title, '带 BOM 的标题')
  assert.equal(t.messages.length, 1)
  assert.equal(t.messages[0].speaker, 'A')
})

test('parseMarkdownTranscript 只有空白的 "## " 不算发言人，制表符分隔算', () => {
  const t = parseMarkdownTranscript('## A\n第一段\n##   \n第二段\n##\tB\n第三段')
  assert.deepEqual(
    t.messages.map((m) => m.speaker),
    ['A', 'B'],
  )
  assert.match(t.messages[0].text, /第一段[\s\S]*第二段/)
  assert.equal(t.messages[1].text, '第三段')
})

test('parseJsonlTranscript 去掉开头的 UTF-8 BOM', () => {
  const t = parseJsonlTranscript('\uFEFF{"title":"T"}\n{"speaker":"A","role":"agent","text":"x"}')
  assert.equal(t.title, 'T')
  assert.equal(t.messages.length, 1)
})

test('parseJsonlTranscript 某行不是 JSON 时报错带文件名和行号', () => {
  assert.throws(
    () => parseJsonlTranscript('{"title":"T"}\n\n{oops', 'talk.jsonl'),
    (e: unknown) => {
      assert.ok(e instanceof Error)
      assert.match(e.message, /talk\.jsonl:3/)
      assert.match(e.message, /JSON/)
      return true
    },
  )
})

test('parseJsonlTranscript 某行字段不合法时报错带文件名、行号和字段', () => {
  assert.throws(
    () => parseJsonlTranscript('{"speaker":"A","role":"agent","text":"ok"}\n{"speaker":"B","role":"boss","text":"x"}', 'talk.jsonl'),
    (e: unknown) => {
      assert.ok(e instanceof Error)
      assert.match(e.message, /talk\.jsonl:2/)
      assert.match(e.message, /role/)
      return true
    },
  )
})

test('createFileSource 解析 jsonl 出错时带上文件路径', async () => {
  const dir = await tmp()
  const path = join(dir, 'bad.jsonl')
  await writeFile(path, '{"speaker":"A","role":"agent"}\n', 'utf8')
  await assert.rejects(createFileSource(path).load(), (e: unknown) => {
    assert.ok(e instanceof Error)
    assert.ok(e.message.includes(`${path}:1`), e.message)
    assert.match(e.message, /text/)
    return true
  })
})
