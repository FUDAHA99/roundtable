import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import {
  ISSUES_FILE,
  META_FILE,
  createSessionDir,
  localDateString,
  readIssueState,
  readJson,
  readMeta,
  sessionDirName,
  slugify,
  updateIssueState,
  writeAtomic,
  writeMeta,
} from '../src/store.js'
import { IssueStateSchema } from '../src/types.js'

const dirs: string[] = []
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'rt-'))
  dirs.push(d)
  return d
}
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

test('slugify 去掉路径非法字符并截断', () => {
  assert.equal(slugify('支付 方案: v2/final?'), '支付-方案-v2-final')
  assert.equal(slugify('   '), 'session')
  assert.equal(slugify('x'.repeat(100)).length, 40)
  assert.equal(slugify('C:\\Users\\x'), 'C-Users-x')
})

test('localDateString 用本地日期，个位数月日补零', () => {
  assert.equal(localDateString(new Date(2026, 0, 5, 0, 30)), '2026-01-05')
  assert.equal(localDateString(new Date(2026, 11, 31, 23, 59)), '2026-12-31')
})

test('sessionDirName 以本地日期开头', () => {
  assert.equal(sessionDirName('支付方案', new Date('2026-09-28T10:00:00Z')), '2026-09-28-支付方案')
  assert.equal(sessionDirName('x', new Date(2026, 8, 29, 2, 30)), '2026-09-29-x')
})

test('writeAtomic 不留临时文件', async () => {
  const dir = await tmp()
  const file = join(dir, 'a.json')
  await writeAtomic(file, '{"v":1}')
  await writeAtomic(file, '{"v":2}')
  assert.equal(await readFile(file, 'utf8'), '{"v":2}')
  assert.deepEqual(await readdir(dir), ['a.json'])
})

test('updateIssueState 只改传入的项并原子落盘', async () => {
  const root = await tmp()
  const dir = await createSessionDir(root, '测试', new Date('2026-09-28T00:00:00Z'))
  await writeAtomic(
    join(dir, ISSUES_FILE),
    JSON.stringify({
      items: [
        { id: 'a1', title: 't1', status: 'proposed' },
        { id: 'a2', title: 't2', status: 'proposed' },
      ],
    }),
  )
  await updateIssueState(dir, (s) => ({
    ...s,
    items: s.items.map((i) => (i.id === 'a2' ? { ...i, status: 'skipped' as const } : i)),
  }))
  const state = await readIssueState(dir)
  assert.equal(state.items[0].status, 'proposed')
  assert.equal(state.items[1].status, 'skipped')
})

test('readJson 报错带文件名', async () => {
  const dir = await tmp()
  const bad = join(dir, 'bad.json')
  await writeAtomic(bad, '{oops')
  await assert.rejects(readJson(bad, IssueStateSchema), (e: Error) => e.message.includes('bad.json'))
  await writeAtomic(bad, '{"items":"nope"}')
  await assert.rejects(readJson(bad, IssueStateSchema), (e: Error) => e.message.includes('bad.json'))
})

test('readMeta：没有 meta.json 时返回 {}，写入后能读回；坏 JSON 报错带文件名', async () => {
  const dir = await tmp()
  assert.deepEqual(await readMeta(dir), {})
  await writeMeta(dir, { groupId: 'g1', threadId: 'th-1' })
  assert.deepEqual(await readMeta(dir), { groupId: 'g1', threadId: 'th-1' })
  assert.deepEqual(JSON.parse(await readFile(join(dir, META_FILE), 'utf8')), { groupId: 'g1', threadId: 'th-1' })
  await writeMeta(dir, {})
  assert.equal(await readFile(join(dir, META_FILE), 'utf8'), '{}')
  assert.deepEqual(await readdir(dir), [META_FILE])
  await writeAtomic(join(dir, META_FILE), '{oops')
  await assert.rejects(readMeta(dir), (e: Error) => e.message.includes(META_FILE))
})

test('createSessionDir：同名目录已存在时追加 -2、-3，不复用已有目录，也不动里面的文件', async () => {
  const root = join(await tmp(), 'nested', 'sessions')
  const d = new Date(2026, 8, 28, 10, 0)
  const first = await createSessionDir(root, '支付方案', d)
  await writeAtomic(join(first, ISSUES_FILE), '{"items":[]}')
  const second = await createSessionDir(root, '支付方案', d)
  const third = await createSessionDir(root, '支付方案', d)
  assert.equal(basename(first), '2026-09-28-支付方案')
  assert.equal(basename(second), '2026-09-28-支付方案-2')
  assert.equal(basename(third), '2026-09-28-支付方案-3')
  assert.deepEqual((await readdir(root)).sort(), ['2026-09-28-支付方案', '2026-09-28-支付方案-2', '2026-09-28-支付方案-3'])
  assert.equal(await readFile(join(first, ISSUES_FILE), 'utf8'), '{"items":[]}')
  assert.deepEqual(await readdir(second), [])
})

test('readMeta：JSON 合法但不符合形状时报错带文件名和字段名', async () => {
  const dir = await tmp()
  await writeAtomic(join(dir, META_FILE), '{"groupId":1}')
  await assert.rejects(readMeta(dir), (e: Error) => e.message.includes(META_FILE) && /groupId/.test(e.message))
})
