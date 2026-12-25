// v0.1 单公司布局 → v0.2 多公司布局（设计 4.2）。
// 旧布局：data/company.md、data/personas/、data/templates/、data/rooms/ 直接放在数据目录下。
// 新布局：全部搬进 data/companies/default/，company.md 改名 profile.md。
// 先整目录备份到 <data>.backup-<时间戳>/，再逐项搬；每项独立判断，中途断了下次启动接着搬（幂等）。
import { cp, mkdir, readFile, rename, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { CompanyStore, DEFAULT_COMPANY_ID } from './company-store.js'

export type MigrationResult = {
  /** 这次有没有真的搬东西 */
  migrated: boolean
  backupDir?: string
  companyId?: string
  log: string[]
}

export type MigrateOptions = {
  now?: () => Date
  log?: (line: string) => void
  /** 公司档案里读不到标题时用的公司名 */
  defaultName?: string
  /** 测试可关掉备份 */
  backup?: boolean
}

/** 旧布局下会出现在数据目录根的东西 → 新公司目录里的名字 */
const LEGACY_ITEMS: Array<{ from: string; to: string }> = [
  { from: 'company.md', to: 'profile.md' },
  { from: 'personas', to: 'personas' },
  { from: 'templates', to: 'templates' },
  { from: 'rooms', to: 'rooms' },
]

async function exists(p: string): Promise<boolean> {
  return stat(p).then(
    () => true,
    () => false,
  )
}

/** 公司档案里第一个 Markdown 标题（任意层级）当公司名 */
export function companyNameFromProfile(profile: string, fallback: string): string {
  const m = profile.match(/^\s*#{1,6}\s+(.+?)\s*$/m)
  const name = m?.[1]?.trim() ?? ''
  return name.length > 0 && name.length <= 80 ? name : fallback
}

export async function migrateToCompanies(root: string, opts: MigrateOptions = {}): Promise<MigrationResult> {
  const now = opts.now ?? (() => new Date())
  const log: string[] = []
  const say = (line: string) => {
    log.push(line)
    opts.log?.(line)
  }
  const dataRoot = resolve(root)
  const pending = []
  for (const item of LEGACY_ITEMS) if (await exists(join(dataRoot, item.from))) pending.push(item)
  if (pending.length === 0) return { migrated: false, log }

  const stamp = now().toISOString().replace(/[:.]/g, '-')
  let backupDir: string | undefined
  if (opts.backup !== false) {
    backupDir = `${dataRoot}.backup-${stamp}`
    await cp(dataRoot, backupDir, { recursive: true })
    say(`迁移前已把数据目录整体备份到 ${backupDir}`)
  }

  const store = new CompanyStore(dataRoot, { now, warn: say })
  const target = store.dirOf(DEFAULT_COMPANY_ID)
  await mkdir(target, { recursive: true })

  for (const item of pending) {
    const from = join(dataRoot, item.from)
    const to = join(target, item.to)
    if (await exists(to)) {
      // 上次搬了一半又被写入了新数据：两边都保留，旧的改名放一边，人工处理
      const aside = `${from}.migrated-${stamp}`
      await rename(from, aside)
      say(`companies/default/${item.to} 已存在，旧的 ${item.from} 改名为 ${aside}，请手工核对`)
    } else {
      await rename(from, to)
      say(`已把 ${item.from} 搬到 companies/default/${item.to}`)
    }
  }

  if (!(await store.get(DEFAULT_COMPANY_ID))) {
    const profile = await readFile(join(target, 'profile.md'), 'utf8').catch(() => '')
    const name = companyNameFromProfile(profile, opts.defaultName ?? '我的公司')
    await store.create(name, { id: DEFAULT_COMPANY_ID })
    say(`已登记默认公司「${name}」（id: ${DEFAULT_COMPANY_ID}）`)
  }

  return { migrated: true, backupDir, companyId: DEFAULT_COMPANY_ID, log }
}
