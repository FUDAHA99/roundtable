import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeEntities, htmlToText, loadFolderDocs, loadUrlDoc } from '../src/knowledge/loaders.js'
import { DEFAULT_EXCLUDE, DEFAULT_INCLUDE } from '../src/knowledge/types.js'

test('文件夹来源：按 include/exclude 收文件，剪掉 node_modules，跳过超大文件，路径用正斜杠', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rt-kb-folder-'))
  await mkdir(join(root, 'docs', 'guide'), { recursive: true })
  await mkdir(join(root, 'node_modules', 'x'), { recursive: true })
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'README.md'), '# 项目\n')
  await writeFile(join(root, 'docs', 'guide', 'install.md'), '# 安装\n步骤')
  await writeFile(join(root, 'docs', 'notes.txt'), '备注')
  await writeFile(join(root, 'node_modules', 'x', 'README.md'), '不该收')
  await writeFile(join(root, 'src', 'index.ts'), 'export {}')
  await writeFile(join(root, 'docs', 'huge.md'), 'x'.repeat(2_000_000))
  const warnings: string[] = []
  const docs = await loadFolderDocs({ path: root, include: DEFAULT_INCLUDE, exclude: DEFAULT_EXCLUDE }, { warn: (m) => warnings.push(m) })
  assert.deepEqual(docs.map((d) => d.docId).sort(), ['README.md', 'docs/guide/install.md', 'docs/notes.txt'])
  assert.equal(docs.find((d) => d.docId === 'docs/guide/install.md')?.text, '# 安装\n步骤')
  assert.ok(warnings.some((w) => w.includes('超大文件') && w.includes('huge.md')))
  await assert.rejects(loadFolderDocs({ path: join(root, 'nope'), include: DEFAULT_INCLUDE, exclude: DEFAULT_EXCLUDE }), /不存在/)
})

test('文件夹来源：总量上限达到后停止并告警', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rt-kb-total-'))
  for (let i = 0; i < 5; i++) await writeFile(join(root, `f${i}.md`), 'a'.repeat(1000))
  const warnings: string[] = []
  const docs = await loadFolderDocs(
    { path: root, include: ['*.md'], exclude: [] },
    { limits: { maxTotalBytes: 2500 }, warn: (m) => warnings.push(m) },
  )
  assert.equal(docs.length, 2)
  assert.ok(warnings.some((w) => w.includes('总量')))
})

test('HTML → 文本：标题变 #，列表变 -，去脚本样式，实体解码，空行压缩', () => {
  const html = `<!doctype html><html><head><title>t</title><style>p{}</style></head><body>
<script>alert(1)</script><h1>产品 &amp; 文档</h1><p>第一段&nbsp;文字</p><h2 class="x">安装</h2>
<ul><li>步骤一</li><li>步骤二</li></ul><div>结尾&#20013;&#x6587;</div></body></html>`
  const text = htmlToText(html)
  assert.match(text, /^# 产品 & 文档/)
  assert.match(text, /第一段 文字/)
  assert.match(text, /## 安装/)
  assert.match(text, /- 步骤一\n- 步骤二/)
  assert.match(text, /结尾中文$/)
  assert.equal(text.includes('alert'), false)
  assert.equal(/\n{3,}/.test(text), false)
  assert.equal(decodeEntities('&lt;a&gt; &quot;q&quot; &apos;s&apos;'), '<a> "q" \'s\'')
})

test('网址来源：HTML 响应压成文本，非 HTML 原样，HTTP 错误与超时抛错', async () => {
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url)
    if (href.endsWith('/page'))
      return new Response('<html><body><h1>你好</h1><p>内容</p></body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })
    if (href.endsWith('/plain.md')) return new Response('# 纯文本\n正文', { headers: { 'content-type': 'text/markdown' } })
    if (href.endsWith('/404')) return new Response('nope', { status: 404 })
    if (href.endsWith('/slow')) {
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))),
      )
    }
    throw new Error('unexpected')
  }) as unknown as typeof fetch
  const page = await loadUrlDoc('https://example.test/page', { fetchImpl })
  assert.equal(page.docId, 'https://example.test/page')
  assert.match(page.text, /^# 你好\n\n内容$/)
  const plain = await loadUrlDoc('https://example.test/plain.md', { fetchImpl })
  assert.equal(plain.text, '# 纯文本\n正文')
  await assert.rejects(loadUrlDoc('https://example.test/404', { fetchImpl }), /HTTP 404/)
  await assert.rejects(loadUrlDoc('https://example.test/slow', { fetchImpl, timeoutMs: 20 }), /超时/)
})
