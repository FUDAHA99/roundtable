// 验证 BM25 评分、索引变更和序列化往返，不依赖外部检索服务。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Bm25Index, type SerializedIndex } from '../src/knowledge/index.js'

function chineseIndex(): Bm25Index {
  const index = new Bm25Index()
  index.add({ id: 'login', text: '登录超时，请检查登录接口的网络连接。' })
  index.add({ id: 'install', text: '安装应用，配置工作目录和运行环境。' })
  index.add({ id: 'network', text: '网络连接超时，可以重试请求。' })
  return index
}

test('三篇中文短文中，登录超时文档排第一', () => {
  assert.equal(chineseIndex().search('登录超时')[0].id, 'login')
})

test('相同长度下词频更多的文档排前', () => {
  const index = new Bm25Index()
  index.add({ id: 'once', text: '登录 文档 安装' })
  index.add({ id: 'twice', text: '登录 登录 安装' })
  assert.deepEqual(
    index.search('登录').map((hit) => hit.id),
    ['twice', 'once'],
  )
})

test('普遍词的分差小于稀有词，评分符合标准公式', () => {
  const index = new Bm25Index({ b: 0 })
  index.add({ id: 'a', text: 'common common rare rare' })
  index.add({ id: 'b', text: 'common rare other other' })
  index.add({ id: 'c', text: 'common other other other' })
  const common = index.search('common')
  const rare = index.search('rare')
  assert.ok(common[0].score - common[1].score < rare[0].score - rare[1].score)
  assert.ok(Math.abs(common[0].score - (Math.log(1 + 0.5 / 3.5) * 2 * 2.2) / 3.2) < 1e-12)
})

test('长度归一化使相同词频的短文档更靠前', () => {
  const index = new Bm25Index()
  index.add({ id: 'long', text: 'login extra words here' })
  index.add({ id: 'short', text: 'login' })
  assert.deepEqual(
    index.search('login').map((hit) => hit.id),
    ['short', 'long'],
  )
})

test('remove 删除命中并更新数量和平均长度', () => {
  const index = chineseIndex()
  assert.equal(index.remove('login'), true)
  assert.equal(index.remove('login'), false)
  assert.equal(index.has('login'), false)
  assert.equal(index.size, 2)
  assert.deepEqual(index.search('登录'), [])
  const fresh = new Bm25Index()
  fresh.add({ id: 'install', text: '安装应用，配置工作目录和运行环境。' })
  fresh.add({ id: 'network', text: '网络连接超时，可以重试请求。' })
  assert.deepEqual(index.search('超时'), fresh.search('超时'))
})

test('同 id 替换清除旧词并保持文档数', () => {
  const index = chineseIndex()
  index.add({ id: 'login', text: '权限 管理' })
  assert.equal(index.size, 3)
  assert.equal(index.has('login'), true)
  assert.deepEqual(index.search('登录'), [])
  assert.equal(index.search('权限')[0].id, 'login')
})

test('按来源批量删除，重复调用返回零', () => {
  const index = new Bm25Index()
  for (const id of ['src#0', 'src#1', 'other#0']) index.add({ id, text: '登录' })
  assert.equal(
    index.removeWhere((id) => id.startsWith('src#')),
    2,
  )
  assert.equal(
    index.removeWhere((id) => id.startsWith('src#')),
    0,
  )
  assert.equal(index.size, 1)
  assert.deepEqual(
    index.search('登录').map((hit) => hit.id),
    ['other#0'],
  )
  assert.equal(
    index.removeWhere(() => true),
    1,
  )
  assert.deepEqual(index.search('登录'), [])
})

test('删除空洞后序列化压实，往返顺序和分数保持一致', () => {
  const index = new Bm25Index({ k1: 1.8, b: 0.4 })
  index.add({ id: 'removed', text: '登录' })
  index.add({ id: 'a', text: '登录 超时 超时' })
  index.add({ id: 'b', text: '登录 超时 文档' })
  index.add({ id: 'empty', text: '' })
  index.remove('removed')
  const json = JSON.parse(JSON.stringify(index.toJSON())) as SerializedIndex
  assert.deepEqual(
    json.docs.map((doc) => doc.id),
    ['a', 'b', 'empty'],
  )
  for (const posting of Object.values(json.postings)) {
    for (const [docIndex] of posting) assert.ok(docIndex >= 0 && docIndex < json.docs.length)
  }
  const restored = Bm25Index.fromJSON(json)
  const before = index.search('登录超时')
  const after = restored.search('登录超时')
  assert.deepEqual(
    after.map((hit) => hit.id),
    before.map((hit) => hit.id),
  )
  after.forEach((hit, i) => assert.ok(Math.abs(hit.score - before[i].score) < 1e-9))
  assert.equal(restored.size, 3)
  assert.equal(restored.remove('a'), true)
  restored.add({ id: 'b', text: '安装' })
  assert.deepEqual(restored.search('登录超时'), [])
  assert.equal(restored.search('安装')[0].id, 'b')
})

test('序列化不受对象原型同名词影响且返回独立数据', () => {
  const index = new Bm25Index()
  index.add({ id: 'a', text: 'constructor tostring' })
  const json = index.toJSON()
  assert.deepEqual(Bm25Index.fromJSON(json).search('constructor'), index.search('constructor'))
  const term: string = 'constructor'
  json.docs[0].len = 99
  json.postings[term][0][1] = 99
  assert.equal(index.toJSON().docs[0].len, 2)
  assert.equal(index.toJSON().postings[term][0][1], 1)
})

test('不支持的索引版本抛错', () => {
  assert.throws(() => Bm25Index.fromJSON({ ...new Bm25Index().toJSON(), version: 2 } as unknown as SerializedIndex), /版本/)
})

test('空查询、无匹配和空索引返回空数组，查询词去重', () => {
  const index = chineseIndex()
  for (const query of ['', ' \n ', 'a !', '不存在']) assert.deepEqual(index.search(query), [])
  assert.deepEqual(new Bm25Index().search('登录'), [])
  assert.deepEqual(index.search('登录 登录'), index.search('登录'))
  const empty = new Bm25Index()
  empty.add({ id: 'empty', text: '' })
  assert.deepEqual(empty.search('登录'), [])
})

test('limit 默认十条并支持指定数量与零', () => {
  const index = new Bm25Index()
  for (let i = 0; i < 12; i++) index.add({ id: String(i), text: '登录' })
  assert.equal(index.search('登录').length, 10)
  assert.equal(index.search('登录', 2).length, 2)
  assert.equal(index.search('登录', 20).length, 12)
  assert.deepEqual(index.search('登录', 0), [])
})
