import { test } from 'node:test'
import assert from 'node:assert/strict'
import { directoryExcluded, globToRegExp, matchesAny } from '../src/knowledge/glob.js'

test('glob：** 跨目录、* 不跨、? 单字符、无目录的模式可在任意层、大小写不敏感', () => {
  assert.equal(matchesAny('docs/guide/install.md', ['**/*.md']), true)
  assert.equal(matchesAny('install.md', ['**/*.md']), true)
  assert.equal(matchesAny('docs/install.MD', ['*.md']), true)
  assert.equal(matchesAny('docs/a/b.txt', ['docs/*.txt']), false)
  assert.equal(matchesAny('docs/b.txt', ['docs/*.txt']), true)
  assert.equal(matchesAny('README', ['**/README*']), true)
  assert.equal(matchesAny('pkg/README.zh.md', ['**/README*']), true)
  assert.equal(matchesAny('a1.md', ['a?.md']), true)
  assert.equal(matchesAny('a12.md', ['a?.md']), false)
  assert.equal(matchesAny('src\\deep\\x.md', ['src/**/*.md']), true, '反斜杠路径也能匹配')
  assert.equal(matchesAny('src/x.md', ['src/**/*.md']), true, '**/ 可以匹配零层')
  assert.equal(globToRegExp('a.b').test('axb'), false, '点号是字面量')
})

test('glob：目录级排除只认 …/** 形式的模式', () => {
  const exclude = ['**/node_modules/**', '**/.git/**', 'dist/**', '**/*.log']
  assert.equal(directoryExcluded('node_modules', exclude), true)
  assert.equal(directoryExcluded('packages/web/node_modules', exclude), true)
  assert.equal(directoryExcluded('.git', exclude), true)
  assert.equal(directoryExcluded('dist', exclude), true)
  assert.equal(directoryExcluded('src/dist', exclude), false, 'dist/** 只指根下的 dist')
  assert.equal(directoryExcluded('logs', exclude), false, '文件模式不剪目录')
  assert.equal(matchesAny('packages/web/node_modules/x/README.md', exclude), true)
})
