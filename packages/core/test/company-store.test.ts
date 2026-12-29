import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CompanyStore, isValidCompanyId } from '../src/store/company-store.js'
import { DataDir } from '../src/store/data-dir.js'

async function store() {
  const root = await mkdtemp(join(tmpdir(), 'rt-companies-'))
  let tick = 0
  const warnings: string[] = []
  const s = new CompanyStore(root, { now: () => new Date(Date.UTC(2026, 8, 30, 0, 0, tick++)), warn: (m) => warnings.push(m) })
  return { root, s, warnings }
}

test('公司 CRUD：新建、列表按创建时间、改名、删除挪进 trash', async () => {
  const { root, s } = await store()
  assert.deepEqual(await s.list(), [])
  const a = await s.create('圆桌科技')
  const b = await s.create('第二家 / 测试:公司')
  assert.equal(a.slug, '圆桌科技')
  assert.equal(b.slug.includes('/'), false, 'slug 去掉路径非法字符')
  assert.deepEqual(
    (await s.list()).map((c) => c.id),
    [a.id, b.id],
  )
  assert.ok((await stat(join(root, 'companies', a.id, 'company.json'))).isFile())

  const renamed = await s.rename(a.id, '新名字')
  assert.equal(renamed.name, '新名字')
  assert.equal((await s.get(a.id))?.name, '新名字')
  assert.ok(renamed.updatedAt > a.updatedAt)

  const trash = await s.remove(b.id)
  assert.ok(trash?.startsWith(join(root, 'trash')))
  assert.equal(await s.get(b.id), undefined)
  assert.deepEqual(
    (await s.list()).map((c) => c.id),
    [a.id],
  )
  assert.equal(await s.remove(b.id), undefined, '再删返回 undefined')
  assert.equal((await readdir(join(root, 'trash'))).length, 1)
})

test('公司目录能直接当 DataDir 的根；company.json 坏了跳过并告警；不合法 id 不碰文件系统', async () => {
  const { root, s, warnings } = await store()
  const a = await s.create('甲')
  const data = new DataDir(s.dirOf(a.id))
  await data.init()
  await data.writeProfile('# 甲\n')
  assert.equal(await data.readProfile(), '# 甲\n')
  assert.ok((await stat(join(root, 'companies', a.id, 'profile.md'))).isFile())

  await assert.rejects(s.create('重复', { id: a.id }), /已存在/)
  await assert.rejects(s.create('   '), /不能为空/)
  assert.equal(isValidCompanyId('../x'), false)
  assert.equal(isValidCompanyId('ok_id-1'), true)
  assert.throws(() => s.dirOf('../etc'), /不合法/)
  assert.equal(await s.get('../etc'), undefined)

  await writeFile(join(root, 'companies', a.id, 'company.json'), '{not json')
  assert.deepEqual(await s.list(), [])
  assert.equal(warnings.length, 1)
})
