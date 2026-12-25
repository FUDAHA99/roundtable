import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CompanyStore } from '../src/store/company-store.js'
import { DataDir } from '../src/store/data-dir.js'
import { companyNameFromProfile, migrateToCompanies } from '../src/store/migrate.js'

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  )

/** 造一份 v0.1 布局的数据目录 */
async function legacyDir() {
  const root = join(await mkdtemp(join(tmpdir(), 'rt-migrate-')), 'data')
  await mkdir(join(root, 'personas'), { recursive: true })
  await mkdir(join(root, 'templates'), { recursive: true })
  await mkdir(join(root, 'rooms', 'r1'), { recursive: true })
  await writeFile(join(root, 'settings.json'), '{}\n')
  await writeFile(join(root, 'company.md'), '# 圆桌科技\n一人公司。\n')
  await writeFile(join(root, 'personas', 'ceo.json'), '{"id":"ceo"}\n')
  await writeFile(join(root, 'rooms', 'r1', 'room.json'), '{"id":"r1"}\n')
  return root
}

test('迁移：备份、搬目录、company.md 改名 profile.md、公司名取档案标题；再跑一次是空操作', async () => {
  const root = await legacyDir()
  const now = () => new Date('2026-09-30T08:00:00Z')
  const r = await migrateToCompanies(root, { now })
  assert.equal(r.migrated, true)
  assert.equal(r.companyId, 'default')
  assert.ok(r.backupDir && (await exists(join(r.backupDir, 'company.md'))), '备份里有旧文件')
  assert.ok(await exists(join(r.backupDir!, 'settings.json')))

  const target = join(root, 'companies', 'default')
  assert.equal(await readFile(join(target, 'profile.md'), 'utf8'), '# 圆桌科技\n一人公司。\n')
  assert.ok(await exists(join(target, 'personas', 'ceo.json')))
  assert.ok(await exists(join(target, 'rooms', 'r1', 'room.json')))
  assert.ok(await exists(join(target, 'templates')))
  assert.equal(await exists(join(root, 'company.md')), false)
  assert.equal(await exists(join(root, 'rooms')), false)
  assert.ok(await exists(join(root, 'settings.json')), '全局文件留在原地')

  const company = await new CompanyStore(root).get('default')
  assert.equal(company?.name, '圆桌科技')
  assert.equal(await new DataDir(target).readProfile(), '# 圆桌科技\n一人公司。\n')

  const again = await migrateToCompanies(root, { now })
  assert.equal(again.migrated, false)
  assert.deepEqual(again.log, [])
  assert.equal((await readdir(dirname(root))).filter((n) => n.startsWith('data.backup-')).length, 1, '没有第二份备份')
})

test('迁移：中断后重跑接着搬；目标已存在时旧的改名放一边；没有档案标题时用默认名', async () => {
  const root = await legacyDir()
  // 模拟上次只搬了 personas 就断了
  await mkdir(join(root, 'companies', 'default', 'personas'), { recursive: true })
  await writeFile(join(root, 'companies', 'default', 'personas', 'new.json'), '{"id":"new"}\n')
  await writeFile(join(root, 'company.md'), '没有标题的档案\n')
  const r = await migrateToCompanies(root, { backup: false, defaultName: '兜底名' })
  assert.equal(r.migrated, true)
  assert.equal(r.backupDir, undefined)
  const target = join(root, 'companies', 'default')
  assert.ok(await exists(join(target, 'personas', 'new.json')), '已有的 personas 保留')
  assert.ok(await exists(join(target, 'rooms', 'r1', 'room.json')), '剩下的目录接着搬')
  const aside = (await readdir(root)).find((n) => n.startsWith('personas.migrated-'))
  assert.ok(aside, '冲突的旧 personas 改名留在原地')
  assert.ok(await exists(join(root, aside!, 'ceo.json')))
  assert.equal((await new CompanyStore(root).get('default'))?.name, '兜底名')
  assert.ok(r.log.some((l) => l.includes('请手工核对')))

  assert.equal(companyNameFromProfile('# 标题 \n正文', 'x'), '标题')
  assert.equal(companyNameFromProfile('正文\n## 二级', 'x'), '二级')
  assert.equal(companyNameFromProfile('', 'x'), 'x')
})

test('迁移：全新的空目录不做任何事', async () => {
  const root = join(await mkdtemp(join(tmpdir(), 'rt-migrate-empty-')), 'data')
  await mkdir(root)
  const r = await migrateToCompanies(root)
  assert.equal(r.migrated, false)
  assert.equal(await exists(join(root, 'companies')), false)
})
